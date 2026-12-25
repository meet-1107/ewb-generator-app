import React, { useCallback, useRef, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Card, Chip, Divider, Field, KeyValue, Notice, ScreenHeader, TextBlock } from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { EinvoiceQr } from '@/components/EinvoiceQr';
import { useColors } from '@/hooks/useColors';
import { useCredits } from '@/hooks/useCredits';
import { api, ApiError, type EinvoiceLogins } from '@/lib/api';
import { formatDate, formatInr, invoiceTotals, isPurchase, uid, withInvoiceStyle, type Invoice, type InvoiceEinvoice } from '@/lib/domain';
import {
  chargesWithoutSac,
  currentEinvoice,
  EINVOICE_CANCEL_HOURS,
  EINVOICE_CANCEL_REASONS,
  einvoiceCancelUntil,
  EINVOICE_DOC_NO,
  EINVOICE_DOC_TYPES,
  einvoiceOn,
  ewbWithEinvoicePossible,
  formatAckDate,
  toEinvoiceInput,
} from '@/lib/einvoice';
import { invoiceBrand, invoiceHtml, invoicePdfLabel, shareHtmlAsPdf } from '@/lib/documents';
import { useAppStore } from '@/state/app-store';

/** An ISO time as IST, e.g. "18 Dec 2026, 10:30 am". */
const istTime = (iso: string | number) => formatAckDate(new Date((typeof iso === 'number' ? iso : Date.parse(iso)) + 19_800_000).toISOString().slice(0, 16));

/**
 * Generates the e-invoice (IRN) of one saved invoice, with its e-way bill in the same step when the
 * transport details are filled. The server holds the credits and charges only what the portal made.
 * Once made, the same screen shows the IRN and cancels it (within 24 hours, the portal's rule).
 * In test mode the IRN is a sample: free, not filed, and the invoice stays editable.
 */
export default function EinvoiceGenerateScreen() {
  const { invoiceId } = useLocalSearchParams<{ invoiceId: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const store = useAppStore();
  const dialog = useDialog();
  const credits = useCredits();
  const invoice = store.invoices.find((item) => item.id === invoiceId);
  const [logins, setLogins] = useState<EinvoiceLogins | null>(null);
  const [withEwb, setWithEwb] = useState<boolean | null>(null);
  const [sacs, setSacs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ title: string; body: string; lines?: string[] } | null>(null);
  const [ewbError, setEwbError] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState<string>('2');
  const [remark, setRemark] = useState('');
  // One key per visit: a repeat after a lost answer gets the IRN already made, never a second charge.
  const requestKey = useRef(uid('einv-'));

  useFocusEffect(useCallback(() => {
    let active = true;
    api.einvoiceCredentials().then((result) => { if (active) setLogins(result); }).catch(() => undefined);
    return () => { active = false; };
  }, []));

  if (!invoice) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.background }}>
        <ScreenHeader title="E-invoice" />
        <View style={styles.body}><Notice tone="warning" title="Invoice not found" body="It may have been deleted on another device." /></View>
      </View>
    );
  }

  const gstin = invoice.sellerGstin.trim().toUpperCase();
  const login = logins?.credentials.find((item) => item.gstin === gstin);
  const testMode = logins?.testMode === true;
  const total = invoiceTotals(invoice).total;
  const canEwb = ewbWithEinvoicePossible(invoice);
  const ewbOn = canEwb && (withEwb ?? invoice.ewbRequired !== false);
  const costEinvoice = logins?.costs.einvoice ?? credits.costs.einvoice ?? 5;
  const costEwb = logins?.costs.ewb ?? credits.costs.generate;
  const cost = testMode ? 0 : costEinvoice + (ewbOn ? costEwb : 0);
  const cancelCost = logins?.costs.cancel ?? credits.costs.einvoice_cancel ?? 5;
  const missingSac = chargesWithoutSac(invoice);
  const blockers = [
    ...(isPurchase(invoice) ? ['A purchase gets its e-invoice from the seller.'] : []),
    ...(!EINVOICE_DOC_TYPES.includes((invoice.documentType || 'Tax invoice').toLowerCase()) ? ['E-invoices are made only for tax invoices, credit notes and debit notes.'] : []),
    ...(invoice.buyerGstin.trim().length !== 15 ? ['The buyer has no GSTIN: e-invoices are only for B2B invoices.'] : []),
    ...(!EINVOICE_DOC_NO.test(invoice.invoiceNumber.trim()) ? ['For an e-invoice the number can have up to 16 letters, digits, / and -, and cannot start with 0, / or -.'] : []),
    ...(!einvoiceOn(store.business, gstin) ? [`E-invoice is off for ${gstin}. Turn it on in the E-invoice tab.`] : []),
  ];

  // A test IRN stops counting once the server files real ones, and a cancelled one once the invoice is renumbered.
  const done = currentEinvoice(invoice, Boolean(logins?.available && !logins.testMode));
  // The portal keeps an IRN while the e-way bill made with it is active.
  const linkedEwb = done?.ewbNumber ? store.ewbs.find((ewb) => ewb.ewbNumber === done.ewbNumber) : undefined;
  const ewbBlocks = Boolean(linkedEwb && linkedEwb.status !== 'cancelled');
  const cancelUntil = done ? einvoiceCancelUntil(done) : 0;
  const canCancel = Boolean(done && !done.cancelledAt && (done.testMode || Date.now() < cancelUntil));

  const openLogin = async (message: string) => {
    const open = await dialog.confirm({ title: 'E-invoice login needed', message, confirmLabel: 'Add login', cancelLabel: 'Not now', tone: 'warning', icon: 'key' });
    if (open) router.dismissTo({ pathname: '/(tabs)/einvoice', params: { gstin } });
  };

  const generate = async () => {
    if (busy) return;
    setProblem(null);
    // SAC codes typed here are kept on the invoice's charges.
    let current: Invoice = invoice;
    if (missingSac.length) {
      const bad = missingSac.find((charge) => !/^99\d{2,6}$/.test((sacs[charge.id] ?? '').trim()));
      if (bad) return dialog.toast(`Enter the SAC code for ${bad.name || 'the additional charge'} (4 to 8 digits, starting with 99).`, 'danger');
      current = { ...invoice, charges: (invoice.charges ?? []).map((charge) => (sacs[charge.id] ? { ...charge, sac: sacs[charge.id]!.trim() } : charge)), updatedAt: new Date().toISOString() };
      await store.saveInvoice(current);
    }
    const balance = credits.balance;
    if (!testMode && balance !== null && balance < cost) {
      const open = await dialog.confirm({ title: 'Not enough credits', message: `${ewbOn ? 'The e-invoice with its e-way bill' : 'An e-invoice'} uses ${cost} credits. Your wallet has ${balance}.`, confirmLabel: 'Open wallet', cancelLabel: 'Not now', tone: 'warning', icon: 'credit-card' });
      if (open) router.push('/wallet');
      return;
    }
    const ok = testMode
      ? await dialog.confirm({
        title: 'Make a test e-invoice?',
        message: 'Test mode: you get a sample IRN (TEST-…). Nothing is filed with the e-invoice portal and no credits are used. The invoice stays editable.',
        confirmLabel: 'Make test e-invoice',
        icon: 'check-circle',
      })
      : await dialog.confirm({
        title: `Use ${cost} credits?`,
        message: `${ewbOn ? `E-invoice ${costEinvoice} + e-way bill ${costEwb} credits.` : `The e-invoice uses ${costEinvoice} credits.`}${balance !== null ? ` Balance: ${balance} → ${balance - cost}.` : ''} After the IRN the invoice cannot be edited. Credits are refunded automatically if it fails.`,
        confirmLabel: `Use ${cost} credits`,
        icon: 'credit-card',
      });
    if (!ok) return;
    setBusy(true);
    try {
      const result = await api.generateEinvoice(requestKey.current, toEinvoiceInput(current), ewbOn);
      const made = result.einvoice;
      const einvoice: InvoiceEinvoice = {
        irn: made.irn ?? '',
        ackNo: made.ackNo ?? '',
        ackDate: made.ackDate ?? '',
        ...(made.signedQr ? { signedQr: made.signedQr } : {}),
        ...(made.qrImage ? { qrImage: made.qrImage } : {}),
        ...(made.ewbNumber ? { ewbNumber: made.ewbNumber } : {}),
        ...(made.testMode ? { testMode: true } : {}),
        generatedAt: made.completedAt ?? new Date().toISOString(),
        invoiceNumber: made.invoiceNumber || current.invoiceNumber.trim(),
      };
      const now = new Date().toISOString();
      const next: Invoice = result.ewb
        ? { ...current, einvoice, status: 'ewb_generated', ewbId: result.ewb.id, ewbNumber: result.ewb.ewbNumber, ewbRequired: true, updatedAt: now }
        : { ...current, einvoice, status: current.status === 'draft' ? 'ready' : current.status, updatedAt: now };
      await store.saveInvoice(next);
      if (result.ewb) store.upsertEwb(result.ewb);
      if (result.balance !== undefined) store.setWalletBalance(result.balance);
      setEwbError(made.ewbError ?? null);
      dialog.toast(result.replay ? 'This invoice already has its e-invoice' : made.testMode ? 'Test e-invoice made' : result.ewb ? `E-invoice and e-way bill ${result.ewb.ewbNumber} generated` : 'E-invoice generated', 'success');
    } catch (error) {
      if (error instanceof ApiError && error.code === 'credentials_missing') {
        await openLogin(error.message);
      } else if (error instanceof ApiError && error.code === 'insufficient_credits') {
        await credits.handleError(error);
      } else if (error instanceof ApiError) {
        const issues = Array.isArray(error.body.issues) ? (error.body.issues as { message: string }[]).map((issue) => issue.message) : undefined;
        setProblem({
          title: error.code === 'outcome_unknown' ? 'Not confirmed yet' : error.code === 'pending' ? 'Already being submitted' : error.body.code === 'LOGIN_INVALID' ? 'E-invoice login not accepted' : error.body.code === 'IRN_CANCELLED' ? 'This number was cancelled' : 'The portal did not accept it',
          body: error.message,
          ...(issues && issues.length > 1 ? { lines: issues } : {}),
        });
      } else {
        setProblem({ title: 'Could not reach the server', body: 'Check your connection and generate again. You are never charged twice.' });
      }
    } finally {
      setBusy(false);
    }
  };

  const cancelIrn = async () => {
    if (!done || busy) return;
    setProblem(null);
    const balance = credits.balance;
    if (!done.testMode && balance !== null && balance < cancelCost) {
      const open = await dialog.confirm({ title: 'Not enough credits', message: `Cancelling an e-invoice uses ${cancelCost} credits. Your wallet has ${balance}.`, confirmLabel: 'Open wallet', cancelLabel: 'Not now', tone: 'warning', icon: 'credit-card' });
      if (open) router.push('/wallet');
      return;
    }
    const ok = await dialog.confirm(done.testMode
      ? { title: 'Cancel the test e-invoice?', message: 'Free. The invoice then waits for its e-invoice again.', confirmLabel: 'Cancel test IRN', cancelLabel: 'Keep it', tone: 'warning', icon: 'x-circle' }
      : {
        title: `Cancel the e-invoice of ${invoice.invoiceNumber}?`,
        message: `The portal cancels the IRN for good, and invoice number ${invoice.invoiceNumber} can never get another e-invoice. Uses ${cancelCost} credits${balance !== null ? ` (balance ${balance} → ${balance - cancelCost})` : ''}; refunded if the portal refuses.`,
        confirmLabel: `Cancel · ${cancelCost} credits`,
        cancelLabel: 'Keep it',
        tone: 'danger',
        icon: 'x-circle',
      });
    if (!ok) return;
    setBusy(true);
    try {
      const result = await api.cancelEinvoice({ gstin, invoiceNumber: done.invoiceNumber || invoice.invoiceNumber, documentType: invoice.documentType || 'Tax invoice', irn: done.irn, reason, remark: remark.trim() });
      const now = new Date().toISOString();
      if (result.test) {
        // A test IRN never reached the portal: the invoice waits for a real e-invoice again.
        const { einvoice: _gone, ...rest } = invoice;
        await store.saveInvoice({ ...rest, updatedAt: now });
        requestKey.current = uid('einv-');
        setEwbError(null);
        dialog.toast('Test e-invoice cancelled. The invoice waits for its e-invoice again.', 'success');
      } else {
        await store.saveInvoice({ ...invoice, einvoice: { ...done, cancelledAt: result.einvoice.cancelledAt ?? now, cancelReason: reason }, updatedAt: now });
        if (result.balance !== undefined) store.setWalletBalance(result.balance);
        dialog.toast('E-invoice cancelled', 'success');
      }
      setCancelOpen(false);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'credentials_missing') {
        await openLogin(error.message);
      } else if (error instanceof ApiError && error.code === 'insufficient_credits') {
        await credits.handleError(error);
      } else if (error instanceof ApiError) {
        setProblem({
          title: error.code === 'ewb_active' ? 'Cancel the e-way bill first' : error.code === 'too_late' ? 'Too late to cancel' : error.code === 'outcome_unknown' ? 'Not confirmed yet' : error.body.code === 'LOGIN_INVALID' ? 'E-invoice login not accepted' : 'The portal did not cancel it',
          body: error.message,
        });
      } else {
        setProblem({ title: 'Could not reach the server', body: 'Check your connection and try again. Cancelling twice is safe.' });
      }
    } finally {
      setBusy(false);
    }
  };

  const share = () => shareHtmlAsPdf(invoiceHtml(withInvoiceStyle(invoice, store.business), invoiceBrand(store.business, invoice.sellerGstin)), invoicePdfLabel(invoice)).catch((error: Error) => dialog.toast(error.message, 'danger'));
  const problemNotice = problem ? <Notice tone="danger" title={problem.title} body={[problem.body, ...(problem.lines ?? []).map((line) => `• ${line}`)].join('\n')} /> : null;
  const reasonLabel = (code?: string) => EINVOICE_CANCEL_REASONS.find((item) => item.value === code)?.label ?? '';

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader title={done ? (done.cancelledAt ? 'E-invoice cancelled' : done.testMode ? 'Test e-invoice' : 'E-invoice generated') : 'Generate e-invoice'} subtitle={`${invoice.invoiceNumber} · ${invoice.buyerName || 'Buyer'}`} />
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: 24 }]} keyboardShouldPersistTaps="handled">
        <Card style={{ gap: 8 }}>
          <KeyValue label={invoice.documentType || 'Tax invoice'} value={`${invoice.invoiceNumber} · ${formatDate(invoice.invoiceDate)}`} />
          <KeyValue label="Buyer" value={invoice.buyerName} />
          <KeyValue label="Buyer GSTIN" value={invoice.buyerGstin || '—'} mono />
          <KeyValue label="Total" value={formatInr(total)} strong />
        </Card>

        {done ? (
          <>
            {done.cancelledAt ? (
              <Notice tone="danger" title="E-invoice cancelled" body={`Cancelled on ${istTime(done.cancelledAt)}${done.cancelReason ? ` · ${reasonLabel(done.cancelReason)}` : ''}. Invoice number ${invoice.invoiceNumber} cannot get another e-invoice: to bill again, edit the invoice and give it a new number.`} />
            ) : done.testMode ? (
              <Notice tone="warning" title="Test e-invoice" body="A sample IRN from test mode: not filed with the e-invoice portal. Changed the invoice? Cancel this test one (free) and make it again." />
            ) : null}
            {problemNotice}
            <Card style={{ gap: 10, alignItems: 'center' }}>
              {done.cancelledAt ? null : <EinvoiceQr einvoice={done} size={200} />}
              <View style={{ alignSelf: 'stretch', gap: 8 }}>
                <KeyValue label="Ack No." value={done.ackNo || '—'} mono />
                <KeyValue label="Ack date" value={done.ackDate ? formatAckDate(done.ackDate) : '—'} />
                {done.ewbNumber ? <KeyValue label="E-way bill" value={done.ewbNumber} mono /> : null}
                <Divider />
                <TextBlock size={11} color={colors.mutedForeground}>IRN</TextBlock>
                <TextBlock size={12} selectable style={{ fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' }}>{done.irn}</TextBlock>
              </View>
            </Card>
            {ewbError ? <Notice tone="warning" title="The e-way bill was not made" body={`${ewbError} The e-invoice is made; only the e-invoice was charged.`} /> : null}

            {done.cancelledAt ? null : (
              <Card style={{ gap: 10 }}>
                <TextBlock size={15} weight="semibold">Cancel this e-invoice</TextBlock>
                {ewbBlocks && linkedEwb ? (
                  <Notice tone="warning" title={`Cancel e-way bill ${linkedEwb.ewbNumber} first`} body="It was made with this IRN, and the portal keeps the IRN while that e-way bill is active." action="Open e-way bill" onAction={() => router.push(`/ewb/${linkedEwb.id}`)} />
                ) : canCancel ? (
                  <TextBlock size={12} color={colors.mutedForeground}>
                    {done.testMode
                      ? 'A test IRN can be cancelled any time, free. The invoice then waits for its e-invoice again.'
                      : `Possible until ${istTime(cancelUntil)} (${EINVOICE_CANCEL_HOURS} hours after the IRN). After cancelling, this invoice number cannot get another e-invoice. ${cancelCost} credits.`}
                  </TextBlock>
                ) : (
                  <TextBlock size={12} color={colors.mutedForeground}>The portal cancels an e-invoice only within 24 hours of its IRN, and that time has passed. To correct this invoice now, issue a credit note against it.</TextBlock>
                )}
                {canCancel && !ewbBlocks ? (
                  cancelOpen ? (
                    <View style={{ gap: 10 }}>
                      <TextBlock size={13} weight="semibold">Reason</TextBlock>
                      <View style={styles.reasons}>
                        {EINVOICE_CANCEL_REASONS.map((item) => <Chip key={item.value} label={item.label} selected={reason === item.value} onPress={() => setReason(item.value)} />)}
                      </View>
                      <Field label="Remark (optional)" value={remark} onChangeText={setRemark} maxLength={100} placeholder="e.g. Wrong rate entered" />
                      <View style={{ flexDirection: 'row', gap: 10 }}>
                        <Button title="Keep it" variant="outline" disabled={busy} onPress={() => setCancelOpen(false)} style={{ flex: 1 }} />
                        <Button title={done.testMode ? 'Cancel test IRN' : `Cancel · ${cancelCost} credits`} icon="x-circle" variant="danger" loading={busy} disabled={busy} onPress={() => void cancelIrn()} style={{ flex: 2 }} testID="einvoice-cancel-confirm" />
                      </View>
                    </View>
                  ) : (
                    <Button title="Cancel e-invoice" icon="x-circle" variant="outline" onPress={() => setCancelOpen(true)} testID="einvoice-cancel" />
                  )
                ) : null}
              </Card>
            )}
          </>
        ) : (
          <>
            {blockers.map((text) => <Notice key={text} tone="danger" title="Cannot generate" body={text} />)}
            {logins && !logins.available ? <Notice tone="warning" title="E-invoice is not switched on on the server yet" body="Generating works once the server is ready." /> : null}
            {testMode && !blockers.length ? <Notice tone="warning" title="Test mode" body="You get a sample IRN (TEST-…): not filed with the portal, no credits used. Use it to try the steps." /> : null}
            {logins && !login && !blockers.length ? (
              <Notice tone="warning" title="Add the API login first" body={`No API login is saved for ${gstin} yet. Your e-way bill API login works for e-invoices too, or add an e-invoice API login.`} action="Add login" onAction={() => router.dismissTo({ pathname: '/(tabs)/einvoice', params: { gstin } })} />
            ) : null}
            {login?.status === 'refused' && login.source === 'ewb' && !testMode ? <Notice tone="warning" title="E-invoice login needed" body="The e-invoice portal did not accept your e-way bill API login for this GSTIN. Add an e-invoice API login in the E-invoice tab, then generate." action="Add login" onAction={() => router.dismissTo({ pathname: '/(tabs)/einvoice', params: { gstin } })} /> : null}
            {login?.status === 'refused' && login.source !== 'ewb' && !testMode ? <Notice tone="danger" title="Last e-invoice login was refused" body="Save the correct e-invoice API login in the E-invoice tab, then generate again." action="Fix login" onAction={() => router.dismissTo({ pathname: '/(tabs)/einvoice', params: { gstin } })} /> : null}

            {missingSac.length ? (
              <Card style={{ gap: 10 }}>
                <TextBlock size={15} weight="semibold">SAC code of the additional charges</TextBlock>
                <TextBlock size={12} color={colors.mutedForeground}>On the e-invoice each charge is an item with its own SAC code. It is saved on the invoice.</TextBlock>
                {missingSac.map((charge) => (
                  <Field key={charge.id} label={`${charge.name || 'Charge'} · ${formatInr(charge.amountPaise)}`} required value={sacs[charge.id] ?? ''} onChangeText={(value) => setSacs((current) => ({ ...current, [charge.id]: value.replace(/\D/g, '') }))} keyboardType="number-pad" maxLength={8} placeholder="SAC code, e.g. 99xxxx" />
                ))}
              </Card>
            ) : null}

            {(invoice.documentType || 'Tax invoice').toLowerCase() === 'tax invoice' ? (
              <Card style={{ gap: 8 }}>
                <View style={styles.switchRow}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <TextBlock size={15} weight="semibold">Also make the e-way bill</TextBlock>
                    <TextBlock size={12} color={colors.mutedForeground}>
                      {invoice.status === 'ewb_generated' ? `This invoice already has e-way bill ${invoice.ewbNumber}.` : canEwb ? `In the same step, with the transport details of this invoice (${invoice.vehicleNumber || invoice.transporterId}). ${testMode ? 'A test e-way bill in test mode.' : `${costEwb} credits more.`}` : 'Add the vehicle number or transporter ID in the invoice to make it in the same step.'}
                    </TextBlock>
                  </View>
                  <Switch value={ewbOn} disabled={!canEwb} onValueChange={setWithEwb} trackColor={{ false: colors.border, true: colors.primary }} thumbColor="#ffffff" accessibilityLabel="Also make the e-way bill" testID="einvoice-with-ewb" />
                </View>
              </Card>
            ) : null}

            {problemNotice}
          </>
        )}
      </ScrollView>
      <View style={[styles.sticky, { backgroundColor: colors.card, borderColor: colors.border, paddingBottom: (Platform.OS === 'web' ? 12 : insets.bottom) + 10 }]}>
        {done ? (
          <>
            <Button title="Share PDF" icon="share" variant="outline" onPress={() => void share()} style={{ flex: 1 }} />
            <Button title="Open invoice" icon="file-text" onPress={() => router.replace({ pathname: '/invoice/[id]', params: { id: invoice.id, view: '1' } })} style={{ flex: 1 }} testID="einvoice-open-invoice" />
          </>
        ) : (
          <Button
            title={busy ? 'Generating…' : testMode ? 'Make test e-invoice · free' : `Generate e-invoice · ${cost} credits`}
            icon="check-circle"
            loading={busy}
            disabled={busy || blockers.length > 0 || (Boolean(logins) && !login) || (logins !== null && !logins.available)}
            onPress={() => void generate()}
            style={{ flex: 1 }}
            testID="einvoice-generate"
          />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 14, maxWidth: 720, width: '100%', alignSelf: 'center' },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  reasons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  sticky: { flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingTop: 12, borderTopWidth: 1 },
});
