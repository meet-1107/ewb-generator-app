import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Switch, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useColors } from '@/hooks/useColors';
import { useWide } from '@/hooks/useWide';
import { Button, Card, Divider, Field, Heading, ListRow, LoadMore, Notice, Page, SectionTitle, Sheet, StatusPill, TextBlock } from '@/components/AppUI';
import { useLoadMore } from '@/hooks/useLoadMore';
import { AccountButton } from '@/components/Brand';
import { EinvoiceIcon } from '@/components/EinvoiceIcon';
import { useDialog } from '@/components/Dialog';
import { api, ApiError, type EinvoiceLogins, type EwbCredential } from '@/lib/api';
import { formatDate, formatInr, gstinProblem, invoiceTotals, type Invoice } from '@/lib/domain';
import { currentEinvoice, einvoiceApplies, einvoiceOn, hasEinvoice } from '@/lib/einvoice';
import { useAppStore } from '@/state/app-store';

const PAGE = 20;

/**
 * E-invoice (IRN): on or off per GSTIN, the e-invoice portal API login of each GSTIN that has it on,
 * the invoices still waiting for their e-invoice, and those that have one. Off (the default), the app
 * works exactly as before.
 */
export default function EinvoiceScreen() {
  const params = useLocalSearchParams<{ gstin?: string; at?: string }>();
  const colors = useColors();
  const wide = useWide();
  const store = useAppStore();
  const dialog = useDialog();
  const business = store.business;
  const [logins, setLogins] = useState<EinvoiceLogins | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const waitingList = useLoadMore(PAGE);
  const madeList = useLoadMore(PAGE);

  const gstins = useMemo(() => {
    const list = new Set<string>();
    if (business?.gstin) list.add(business.gstin.toUpperCase());
    for (const registration of business?.gstRegistrations ?? []) list.add(registration.gstin.toUpperCase());
    return [...list].filter((gstin) => !gstinProblem(gstin));
  }, [business]);
  const nameOf = (gstin: string) => {
    const registration = business?.gstRegistrations?.find((item) => item.gstin.toUpperCase() === gstin);
    return registration?.name || registration?.displayName || business?.name || '';
  };
  const loginOf = (gstin: string): EwbCredential | undefined => logins?.credentials.find((item) => item.gstin === gstin);
  // Only the company switched on the dashboard is listed, so a login is never typed under another GSTIN.
  const activeGstin = (store.activeGstin || business?.defaultGstin || business?.gstin || '').toUpperCase();
  const shownGstin = gstins.includes(activeGstin) ? activeGstin : gstins[0] ?? '';
  const shownList = shownGstin ? [shownGstin] : [];
  /** The GSTIN shown now, when e-invoice is on for it and it has no working login yet (none saved, or refused). */
  const needLogin = logins && shownGstin && einvoiceOn(business, shownGstin) && (!loginOf(shownGstin) || loginOf(shownGstin)!.status === 'refused') ? [shownGstin] : [];

  const load = useCallback(async () => {
    if (!store.workspaceId) return;
    try {
      setLogins(await api.einvoiceCredentials());
    } catch {
      // Offline: the switches still work; the logins show once the server answers.
    }
  }, [store.workspaceId]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  // E-invoice on, using the e-way bill API login: the e-invoice portal is asked once whether it accepts it.
  const checked = useRef(new Set<string>());
  const shownLogin = shownGstin ? loginOf(shownGstin) : undefined;
  const shownOn = Boolean(shownGstin && einvoiceOn(business, shownGstin));
  useEffect(() => {
    if (!shownOn || shownLogin?.source !== 'ewb' || shownLogin.status !== 'unchecked' || checked.current.has(shownGstin)) return;
    checked.current.add(shownGstin);
    api.checkEwbLoginForEinvoice(shownGstin).then(async (result) => {
      if (result.status === 'verified') dialog.toast(result.message, 'success');
      else if (result.status === 'refused') await dialog.alert({ title: 'E-invoice login needed', message: result.message, tone: 'warning' });
      if (result.status !== 'unchecked') await load();
    }, () => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownOn, shownGstin, shownLogin?.source, shownLogin?.status]);

  // From the login form: the steps for this GSTIN; "I have it" there comes back to this form.
  const showGuide = () => {
    const gstin = editing;
    setEditing(null);
    router.push({ pathname: '/einvoice-guide', params: gstin ? { gstin } : {} });
  };
  const open = (gstin: string) => {
    setEditing(gstin);
    const login = loginOf(gstin);
    setUsername(login && login.source !== 'ewb' ? login.username : '');
    setPassword('');
  };
  // Opened from an invoice whose GSTIN has no login yet: straight to that login.
  useEffect(() => {
    if (logins && params.gstin && gstins.includes(params.gstin.toUpperCase())) open(params.gstin.toUpperCase());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(logins), params.gstin, params.at]);

  const toggle = async (gstin: string, value: boolean) => {
    if (!business) return;
    const list = new Set((business.einvoiceGstins ?? []).map((item) => item.toUpperCase()));
    if (value) list.add(gstin); else list.delete(gstin);
    await store.saveBusiness({ ...business, einvoiceGstins: [...list] });
    if (value && logins && !loginOf(gstin)) open(gstin);
    else dialog.toast(value ? `E-invoice on for ${gstin}` : `E-invoice off for ${gstin}`, 'success');
  };

  const save = async () => {
    if (!editing) return;
    if (!username.trim() || !password) return dialog.toast('Enter the e-invoice API username and password.', 'danger');
    setBusy(true);
    try {
      // The server checks the login with the portal before saving it (a few seconds).
      const result = await api.saveEinvoiceCredential(editing, username.trim(), password);
      setEditing(null);
      if (result.verified || result.credential.status !== 'refused') dialog.toast(result.message, result.verified ? 'success' : 'default');
      else await dialog.alert({ title: 'Saved for test mode only', message: result.message, tone: 'warning' });
      await load();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'credentials_invalid') await dialog.alert({ title: 'Login not accepted by the portal', message: error.message, tone: 'danger' });
      else dialog.toast(error instanceof ApiError ? error.message : 'Could not save the login. Check your connection and try again.', 'danger');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (gstin: string) => {
    const ok = await dialog.confirm({ title: `Remove e-invoice login for ${gstin}?`, message: 'E-invoices for this GSTIN cannot be generated until you add it again.', confirmLabel: 'Remove', tone: 'danger', icon: 'trash-2' });
    if (!ok) return;
    try {
      await api.deleteEinvoiceCredential(gstin);
    } catch (error) {
      return dialog.toast(error instanceof ApiError ? error.message : 'Could not remove the login. Check your connection and try again.', 'danger');
    }
    setEditing(null);
    await load();
  };

  // Only the switched company's invoices, like the Dashboard and Invoices tabs.
  const saved = store.invoices.filter((invoice) => !invoice.unsaved && invoice.status !== 'draft' && (!shownGstin || !invoice.sellerGstin || invoice.sellerGstin.toUpperCase() === shownGstin));
  // Once the server files real e-invoices, test IRNs no longer count: those invoices wait again.
  const live = Boolean(logins?.available && !logins.testMode);
  const waiting = saved.filter((invoice) => einvoiceApplies(invoice, business) && !hasEinvoice(invoice, live))
    .sort((a, b) => b.invoiceDate.localeCompare(a.invoiceDate) || b.createdAt.localeCompare(a.createdAt));
  const made = saved.filter((invoice) => hasEinvoice(invoice, live)).sort((a, b) => (b.einvoice?.generatedAt ?? '').localeCompare(a.einvoice?.generatedAt ?? ''));
  /** Laid out like the Invoices list: the party on its own line, then the invoice number and amount, then date · type and what to do. */
  const row = (invoice: Invoice, onPress: () => void, right: React.ReactNode) => (
    <Pressable
      key={invoice.id}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${invoice.buyerName || 'Buyer'}, ${invoice.documentType || 'Tax invoice'} ${invoice.invoiceNumber}, ${formatInr(invoiceTotals(invoice).total)}`}
      style={wide ? styles.half : undefined}
    >
      {({ pressed }) => (
        <Card style={[styles.card, pressed ? { opacity: 0.88, transform: [{ scale: 0.995 }] } : undefined] as never}>
          <TextBlock size={16} weight="bold" numberOfLines={1}>{invoice.buyerName || 'Buyer not added'}</TextBlock>
          <View style={styles.itemLine}>
            <TextBlock size={13} weight="semibold" color={colors.primary} numberOfLines={1} style={{ flexShrink: 1 }}>{invoice.invoiceNumber || 'No number'}</TextBlock>
            <TextBlock size={16} weight="bold" style={{ flexShrink: 0 }}>{formatInr(invoiceTotals(invoice).total)}</TextBlock>
          </View>
          <View style={styles.itemLine}>
            <View style={styles.dateRow}>
              <Feather name="calendar" size={12} color={colors.mutedForeground} />
              <TextBlock size={12} color={colors.mutedForeground} numberOfLines={1} style={{ flexShrink: 1 }}>{formatDate(invoice.invoiceDate)}{' · '}{invoice.documentType || 'Tax invoice'}</TextBlock>
            </View>
            {right}
          </View>
        </Card>
      )}
    </Pressable>
  );
  const generateLink = (
    <View style={styles.action}>
      <TextBlock size={12} weight="semibold" color={colors.primary}>Generate</TextBlock>
      <Feather name="chevron-right" size={14} color={colors.primary} />
    </View>
  );
  const einvoicePill = (invoice: Invoice) => {
    const einvoice = currentEinvoice(invoice, live);
    if (einvoice?.cancelledAt) return <StatusPill label="Cancelled" tone="red" icon="x" />;
    return einvoice?.testMode ? <StatusPill label="Test IRN" tone="amber" icon="check" /> : <StatusPill label="IRN" tone="green" icon="check" />;
  };
  const loginStatus = (login?: EwbCredential) => (!login ? { label: 'Add login', tone: 'amber' as const } : login.status === 'refused' ? (login.source === 'ewb' ? { label: 'Add login', tone: 'amber' as const } : { label: 'Fix login', tone: 'red' as const }) : login.status === 'verified' ? { label: 'Verified', tone: 'green' as const } : { label: login.source === 'ewb' ? 'Ready' : 'Saved', tone: 'neutral' as const });
  const loginDetail = (login?: EwbCredential) => {
    if (!login) return 'Needed to generate e-invoices for this GSTIN';
    if (login.source === 'ewb') {
      if (login.status === 'refused') return 'Your e-way bill API login was not accepted for e-invoices · tap to add an e-invoice login';
      return `${login.username} · your e-way bill API login${login.status === 'verified' ? ', verified for e-invoices' : ', used for e-invoices too'}`;
    }
    return `${login.username}${login.status === 'refused' ? ' · refused by the portal, tap to fix' : login.status === 'verified' ? ' · verified with the portal' : ' · not checked yet'}`;
  };
  /** The e-way bill API login this GSTIN uses for e-invoices, when the e-invoice portal has not refused it. */
  const sharedLogin = editing ? loginOf(editing) : undefined;
  const sharedInUse = sharedLogin?.source === 'ewb' && sharedLogin.status !== 'refused' ? sharedLogin : undefined;

  return (
    <>
      <Page contentStyle={styles.page} onRefresh={load} onEndReached={() => (waiting.length > waitingList.limit ? waitingList.more(waiting.length) : madeList.more(made.length))}>
        <Heading eyebrow="GST" title="E-invoice" subtitle="IRN and signed QR for your B2B tax invoices" right={<AccountButton />} />
        {logins && !logins.available ? <Notice tone="warning" title="E-invoice is not switched on on the server yet" body="You can turn it on and save your login now; generating works once the server is ready." /> : null}
        {logins?.available && logins.testMode ? <Notice tone="warning" title="Test mode" body="E-invoices made now are samples (TEST-…): not filed with the portal and free. Try every step with them; real e-invoices start when test mode is turned off on the server." /> : null}

        {shownGstin && !einvoiceOn(business, shownGstin) ? (
          <Card style={styles.intro}>
            <View style={[styles.icon, { backgroundColor: colors.accent }]}><EinvoiceIcon size={28} color={colors.primary} /></View>
            <TextBlock size={17} weight="bold" style={styles.center}>Does your business need e-invoices?</TextBlock>
            <TextBlock size={14} color={colors.mutedForeground} style={styles.center}>E-invoice is required once your turnover crossed ₹5 crore in any year since 2017-18. Turn it on below for that GSTIN: every saved B2B tax invoice, credit note and debit note then offers Generate e-invoice. Not needed? Leave it off and nothing changes.</TextBlock>
          </Card>
        ) : null}

        {needLogin.length ? (
          <Card style={{ gap: 10, borderColor: colors.primary }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={[styles.guideIcon, { backgroundColor: colors.accent }]}><Feather name="key" size={18} color={colors.primary} /></View>
              <TextBlock size={15} weight="semibold" style={{ flex: 1 }}>How to create the e-invoice API login</TextBlock>
            </View>
            {loginOf(needLogin[0])?.source === 'ewb' ? (
              <TextBlock size={12} color={colors.mutedForeground}>{`The e-invoice portal did not accept your e-way bill API login for ${needLogin[0]}, so it needs its own e-invoice API login. One time on the e-invoice portal, in 10 short steps.`}</TextBlock>
            ) : (
              <TextBlock size={12} color={colors.mutedForeground}>{`Needed for ${needLogin[0]}. Already made an e-way bill API login for it through our GSP? Add that one: e-invoices use it too. Otherwise create an e-invoice API login on the e-invoice portal, in 10 short steps.`}</TextBlock>
            )}
            <Button title="See the steps" icon="book-open" onPress={() => router.push({ pathname: '/einvoice-guide', params: { gstin: needLogin[0] } })} testID="einvoice-guide-open" />
            {!loginOf(needLogin[0]) ? <Button title="Add e-way bill API login" icon="truck" variant="outline" onPress={() => router.push({ pathname: '/ewb-login', params: { gstin: needLogin[0], from: 'ewb' } })} testID="einvoice-add-ewb-login" /> : null}
          </Card>
        ) : null}

        <SectionTitle title="Your GSTIN" />
        {gstins.length > 1 ? <TextBlock size={12} color={colors.mutedForeground} style={{ marginTop: -6 }}>Showing the company you switched to. For another GSTIN, switch company on the Dashboard.</TextBlock> : null}
        {shownList.length ? (
          <Card style={styles.list}>
            {shownList.map((gstin, index) => {
              const on = einvoiceOn(business, gstin);
              const login = loginOf(gstin);
              const status = loginStatus(login);
              return (
                <React.Fragment key={gstin}>
                  {index ? <Divider /> : null}
                  <View style={styles.gstinRow}>
                    <View style={{ flex: 1, gap: 2 }}>
                      <TextBlock size={15} weight="semibold">{gstin}</TextBlock>
                      {nameOf(gstin) ? <TextBlock size={12} color={colors.mutedForeground} numberOfLines={1}>{nameOf(gstin)}</TextBlock> : null}
                    </View>
                    <TextBlock size={12} weight="semibold" color={on ? colors.primary : colors.mutedForeground}>{on ? 'On' : 'Off'}</TextBlock>
                    <Switch
                      value={on}
                      onValueChange={(value) => void toggle(gstin, value)}
                      trackColor={{ false: colors.border, true: colors.primary }}
                      thumbColor="#ffffff"
                      accessibilityLabel={`E-invoice for ${gstin}`}
                      testID={`einvoice-switch-${gstin}`}
                    />
                  </View>
                  {on ? (
                    <ListRow
                      icon="key"
                      title="E-invoice API login"
                      detail={loginDetail(login)}
                      right={<StatusPill label={status.label} tone={status.tone} />}
                      onPress={() => open(gstin)}
                      testID={`einvoice-login-${gstin}`}
                    />
                  ) : null}
                </React.Fragment>
              );
            })}
          </Card>
        ) : (
          <Notice title="Add your GSTIN first" body="Your business GSTIN is set in Account." action="Open account" onAction={() => router.push('/account')} />
        )}

        {shownGstin && einvoiceOn(business, shownGstin) ? (
          <>
            <SectionTitle title="Waiting for e-invoice" count={waiting.length} />
            {waiting.length ? (
              <>
                <View style={[styles.cards, wide && styles.cardsWide]}>
                  {waiting.slice(0, waitingList.limit).map((invoice) => row(invoice, () => router.push({ pathname: '/einvoice/[invoiceId]', params: { invoiceId: invoice.id } }), generateLink))}
                </View>
                <LoadMore remaining={waiting.length - waitingList.limit} loading={waitingList.loading} onPress={() => waitingList.more(waiting.length)} noun="more invoices" />
              </>
            ) : <TextBlock size={13} color={colors.mutedForeground}>No saved B2B invoice is waiting. New ones show here after you save them.</TextBlock>}
          </>
        ) : null}

        {made.length ? (
          <>
            <SectionTitle title="E-invoices generated" count={made.length} />
            <View style={[styles.cards, wide && styles.cardsWide]}>
              {made.slice(0, madeList.limit).map((invoice) => row(invoice, () => router.push({ pathname: '/invoice/[id]', params: { id: invoice.id, view: '1' } }), einvoicePill(invoice)))}
            </View>
            <LoadMore remaining={made.length - madeList.limit} loading={madeList.loading} onPress={() => madeList.more(made.length)} noun="more e-invoices" />
          </>
        ) : null}

      </Page>

      <Sheet
        visible={Boolean(editing)}
        onClose={() => { if (!busy) setEditing(null); }}
        title={`E-invoice login for ${editing ?? ''}`}
        footer={<View style={{ flexDirection: 'row', gap: 10 }}>
          {editing && loginOf(editing) && loginOf(editing)!.source !== 'ewb' ? <Button title="Remove" variant="danger" onPress={() => void remove(editing)} style={{ flex: 1 }} /> : null}
          <Button title={busy ? 'Checking with the portal…' : 'Check and save'} onPress={() => void save()} loading={busy} style={{ flex: 2 }} testID="einvoice-login-save" />
        </View>}
      >
        <View style={{ paddingHorizontal: 18, gap: 12 }}>
          <View style={[styles.formHead, { backgroundColor: colors.muted }]}>
            {sharedInUse ? <TextBlock size={12} weight="semibold" style={{ lineHeight: 17 }}>{`E-invoices already use your e-way bill API login (${sharedInUse.username}). Save a login here only if you made a separate one for e-invoices.`}</TextBlock> : null}
            <TextBlock size={12} color={colors.mutedForeground} style={{ lineHeight: 17 }}>An API login made for our GSP: on the e-invoice portal under API Registration → Create API User → Through GSP. Not your GST portal login. It is checked with the portal when you save.</TextBlock>
            <Pressable onPress={showGuide} accessibilityRole="link" hitSlop={8} testID="einvoice-login-how">
              <TextBlock size={13} weight="semibold" color={colors.primary}>Don’t have it yet? See how to create it →</TextBlock>
            </Pressable>
          </View>
          <Field label="E-invoice API username" required value={username} onChangeText={setUsername} autoCapitalize="none" testID="einvoice-username" />
          <Field label="E-invoice API password" required value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" testID="einvoice-password" />
        </View>
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  page: { gap: 14 },
  intro: { alignItems: 'center', gap: 10, paddingVertical: 24, paddingHorizontal: 20 },
  guideIcon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  icon: { width: 58, height: 58, borderRadius: 29, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  center: { textAlign: 'center' },
  list: { padding: 0, gap: 0 },
  gstinRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 14 },
  formHead: { borderRadius: 12, padding: 12, gap: 6 },
  cards: { gap: 10 },
  cardsWide: { flexDirection: 'row', flexWrap: 'wrap' },
  half: { flexBasis: '40%', flexGrow: 1, maxWidth: '49.6%' },
  card: { padding: 14, gap: 6, borderRadius: 18 },
  itemLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  dateRow: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 5 },
  action: { flexDirection: 'row', alignItems: 'center', gap: 2 },
});
