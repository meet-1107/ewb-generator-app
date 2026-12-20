import React, { useCallback, useRef, useState } from 'react';
import { Linking, ScrollView, Share, StyleSheet, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Card, Field, ScreenHeader, StatusPill, TextBlock } from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { api, ApiError, type EinvoiceLogins } from '@/lib/api';
import { GuideImage } from '@/components/GuideImage';
import { useColors } from '@/hooks/useColors';
import { EINVOICE_PORTAL_URL, einvoiceOn } from '@/lib/einvoice';
import { EINVOICE_GUIDE_STEPS, einvoiceGuideText } from '@/lib/einvoice-guide';
import { useAppStore } from '@/state/app-store';

const BEFORE = [
  'E-invoicing is on for your GSTIN on the portal (it applies above ₹5 crore turnover).',
  'You have your e-invoice portal login and the registered mobile for the OTP.',
  'Already made an e-way bill API login for this GSTIN through our GSP? E-invoices use it too, so you need these steps only if the e-invoice portal does not accept it.',
];

const REFUSED = [
  'It was made for another GSP or software: make a new one for our GSP (step 7).',
  'The password has symbols: make one with letters and digits only.',
  'The GST portal login was typed instead of the API login made for our GSP.',
];

/**
 * How to create the e-invoice API login, step by step (lib/einvoice-guide.ts), then the API username and
 * password boxes to save it. Opened from the E-invoice tab and from Account → API logins.
 */
export default function EinvoiceGuideScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const store = useAppStore();
  const dialog = useDialog();
  const business = store.business;
  const gstins = [...new Set([business?.gstin, ...(business?.gstRegistrations ?? []).map((item) => item.gstin)].filter((item): item is string => Boolean(item)).map((item) => item.toUpperCase()))];
  // The company switched on the dashboard only, so the login is never saved under another GSTIN.
  const activeGstin = (store.activeGstin || business?.defaultGstin || business?.gstin || '').toUpperCase();
  const gstin = gstins.includes(activeGstin) ? activeGstin : gstins[0] ?? '';
  const company = business?.gstRegistrations?.find((item) => item.gstin.toUpperCase() === gstin)?.name || business?.name || '';
  const [logins, setLogins] = useState<EinvoiceLogins | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const scroll = useRef<ScrollView>(null);
  const current = logins?.credentials.find((item) => item.gstin.toUpperCase() === gstin);
  /** Its own e-invoice login; else the e-way bill API login e-invoices use (`shared`). */
  const saved = current?.source === 'ewb' ? undefined : current;
  const shared = current?.source === 'ewb' ? current : undefined;

  const workspaceId = store.workspaceId;
  const load = useCallback(async () => {
    if (!workspaceId) return;
    try { setLogins(await api.einvoiceCredentials()); } catch { /* the boxes still work; the status shows once it loads */ }
  }, [workspaceId]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const share = () => void Share.share({ message: einvoiceGuideText(gstin, business?.name) }).catch(() => undefined);
  const addLogin = () => scroll.current?.scrollToEnd({ animated: true });

  const save = async () => {
    if (!gstin) return dialog.toast('Add your GSTIN in Account first.', 'danger');
    if (!username.trim() || !password) return dialog.toast('Enter the e-invoice API username and password.', 'danger');
    setBusy(true);
    try {
      // The server checks the login with the portal before saving it (a few seconds).
      const result = await api.saveEinvoiceCredential(gstin, username.trim(), password);
      setPassword('');
      if (result.verified || result.credential.status !== 'refused') dialog.toast(result.message, result.verified ? 'success' : 'default');
      else await dialog.alert({ title: 'Saved for test mode only', message: result.message, tone: 'warning' });
      await load();
      // E-invoices are made only for GSTINs switched on in the E-invoice tab: offer it here.
      if (business && !einvoiceOn(business, gstin)) {
        const on = await dialog.confirm({ title: `Turn on e-invoice for ${gstin}?`, message: 'Saved invoices for this GSTIN will then get an e-invoice (IRN) when you choose.', confirmLabel: 'Turn on' });
        if (on) await store.saveBusiness({ ...business, einvoiceGstins: [...new Set([...(business.einvoiceGstins ?? []).map((item) => item.toUpperCase()), gstin])] });
      }
    } catch (error) {
      if (error instanceof ApiError && error.code === 'credentials_invalid') await dialog.alert({ title: 'Login not accepted by the portal', message: error.message, tone: 'danger' });
      else dialog.toast(error instanceof ApiError ? error.message : 'Could not save the login. Check your connection and try again.', 'danger');
    } finally {
      setBusy(false);
    }
  };

  const bullets = (lines: string[]) => lines.map((line) => (
    <View key={line} style={styles.bullet}>
      <View style={[styles.dot, { backgroundColor: colors.primary }]} />
      <TextBlock size={13} style={{ flex: 1, lineHeight: 19 }}>{line}</TextBlock>
    </View>
  ));

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader title="E-invoice API login" subtitle="How to create it · about 5 minutes" />
      <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.body, { paddingBottom: 24 }]}>
        {shared && shared.status !== 'refused' ? (
          <Card style={{ gap: 8, borderColor: colors.primary }}>
            <View style={styles.savedRow}>
              <TextBlock size={15} weight="semibold" style={{ flex: 1 }}>You may not need these steps</TextBlock>
              <StatusPill label={shared.status === 'verified' ? 'Verified' : 'Ready'} tone="green" />
            </View>
            <TextBlock size={13} style={{ lineHeight: 19 }}>{shared.status === 'verified'
              ? `E-invoices for ${gstin} use your e-way bill API login (${shared.username}). The e-invoice portal accepted it.`
              : `E-invoices for ${gstin} use your e-way bill API login (${shared.username}). It is checked with the e-invoice portal on your first e-invoice.`}</TextBlock>
          </Card>
        ) : null}
        {shared?.status === 'refused' ? (
          <Card style={{ gap: 8, borderColor: colors.primary }}>
            <TextBlock size={15} weight="semibold">E-invoice API login needed</TextBlock>
            <TextBlock size={13} style={{ lineHeight: 19 }}>{`The e-invoice portal did not accept your e-way bill API login (${shared.username}) for ${gstin}. Create an e-invoice API login with the steps below and save it at the end.`}</TextBlock>
          </Card>
        ) : null}
        <Card style={{ gap: 10 }}>
          <TextBlock size={15} weight="semibold">Before you start</TextBlock>
          {bullets(BEFORE)}
        </Card>

        {EINVOICE_GUIDE_STEPS.map((step, index) => (
          <Card key={step.title} style={{ gap: 10 }}>
            <View style={styles.stepHead}>
              <View style={[styles.stepNo, { backgroundColor: colors.primary }]}>
                <TextBlock size={13} weight="bold" color={colors.primaryForeground}>{String(index + 1)}</TextBlock>
              </View>
              <TextBlock size={15} weight="semibold" style={{ flex: 1 }}>{step.title}</TextBlock>
            </View>
            {step.points.map((point) => <TextBlock key={point} size={13} style={{ lineHeight: 19 }}>{point}</TextBlock>)}
            {step.image ? <GuideImage source={step.image} label={step.title} fitWidth /> : null}
            {step.tip ? (
              <View style={[styles.tip, { backgroundColor: colors.muted }]}>
                <TextBlock size={12} color={colors.mutedForeground} style={{ lineHeight: 17 }}>{step.tip}</TextBlock>
              </View>
            ) : null}
          </Card>
        ))}

        <Card style={{ gap: 10 }}>
          <TextBlock size={15} weight="semibold">If the login is refused</TextBlock>
          {bullets(REFUSED)}
        </Card>

        <Button title="Send these steps to my CA" icon="share-2" variant="outline" onPress={share} testID="einvoice-guide-share" />

        <Card style={{ gap: 12, borderColor: colors.primary }}>
          <TextBlock size={15} weight="semibold">Your e-invoice API login</TextBlock>
          {gstin ? (
            <View style={[styles.tip, { backgroundColor: colors.muted }]}>
              <TextBlock size={13} weight="semibold">{company ? `${company} · ${gstin}` : gstin}</TextBlock>
              {gstins.length > 1 ? <TextBlock size={12} color={colors.mutedForeground}>For another GSTIN, switch company on the Dashboard first.</TextBlock> : null}
            </View>
          ) : null}
          <View style={styles.savedRow}>
            <TextBlock size={13} color={colors.mutedForeground} style={{ flex: 1 }}>
              {saved ? `Saved for ${gstin}: ${saved.username}` : shared && shared.status !== 'refused' ? 'Using your e-way bill API login. Save one here only if you made a separate e-invoice API login.' : gstin ? `Not added yet for ${gstin}.` : 'Add your GSTIN in Account first.'}
            </TextBlock>
            {saved ? <StatusPill label={saved.status === 'verified' ? 'Verified' : saved.status === 'refused' ? 'Refused' : logins?.testMode ? 'Test mode' : 'Not verified'} tone={saved.status === 'verified' ? 'green' : saved.status === 'refused' ? 'red' : 'amber'} /> : null}
          </View>
          <Field label="E-invoice API username" required value={username} onChangeText={setUsername} autoCapitalize="none" placeholder={saved ? 'Type it again to change it' : 'From step 8'} testID="einvoice-guide-username" />
          <Field label="E-invoice API password" required value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" placeholder="Letters and digits" testID="einvoice-guide-password" />
          <TextBlock size={12} color={colors.mutedForeground}>Not your GST portal password. Stored encrypted; checked with the portal before saving.</TextBlock>
          <Button title={busy ? 'Checking with the portal…' : saved ? 'Update and check login' : 'Save and check login'} icon="check" onPress={() => void save()} disabled={busy || !gstin} testID="einvoice-guide-save" />
        </Card>
      </ScrollView>
      <View style={[styles.footer, { borderTopColor: colors.border, backgroundColor: colors.background, paddingBottom: 12 + insets.bottom }]}>
        <Button title="Open portal" icon="external-link" variant="outline" onPress={() => void Linking.openURL(EINVOICE_PORTAL_URL)} style={{ flex: 1 }} />
        <Button title="I have it: add login" icon="key" onPress={addLogin} style={{ flex: 1.3 }} testID="einvoice-guide-add" />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 12, maxWidth: 720, width: '100%', alignSelf: 'center' },
  bullet: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  dot: { width: 6, height: 6, borderRadius: 3, marginTop: 7 },
  stepHead: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  stepNo: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  tip: { borderRadius: 12, padding: 10 },
  savedRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  footer: { flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
});
