import React, { useEffect, useMemo, useState } from 'react';
import { Clipboard, Linking, Pressable, StyleSheet, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import Svg, { Path, Rect } from 'react-native-svg';
import qrcode from 'qrcode-generator';
import { Button, Field, Sheet, TextBlock } from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { useColors } from '@/hooks/useColors';
import { api, ApiError } from '@/lib/api';

/** Rupees with 2 decimals, as UPI apps expect in the `am` field. */
function upiAmount(paise: number) {
  return (paise / 100).toFixed(2);
}

/** The UPI payment link (upi://pay…) that UPI apps open and that the QR code holds. */
export function upiLink(payee: { id: string; name: string }, credits: number, amountPaise: number) {
  const params = [
    ['pa', payee.id],
    ['pn', payee.name],
    ['am', upiAmount(amountPaise)],
    ['cu', 'INR'],
    ['tn', `E-Way Easy ${credits} credits`],
  ];
  return `upi://pay?${params.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&')}`;
}

/** Plain words for what went wrong when sending the UTR. */
function claimError(error: unknown) {
  if (!(error instanceof ApiError)) return 'Could not send the payment details. Please try again.';
  if (error.offline) return 'You appear to be offline. Connect to the internet and tap Submit again.';
  if (error.code === 'bad_utr') return 'That does not look like a UTR. Enter the 12-digit UPI Ref No. from the payment details in your UPI app.';
  if (error.code === 'utr_used') return 'This UTR was already submitted. If you paid again, enter the new payment’s UTR.';
  if (error.code === 'upi_off') return 'UPI payment is not available right now. Please try again later.';
  return error.message;
}

/** A QR code drawn with react-native-svg, with a white quiet zone so any UPI app can scan it. */
function QrCode({ value, size = 220 }: { value: string; size?: number }) {
  const qr = useMemo(() => {
    const code = qrcode(0, 'M');
    code.addData(value);
    code.make();
    const count = code.getModuleCount();
    let d = '';
    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) if (code.isDark(row, col)) d += `M${col + 4} ${row + 4}h1v1h-1z`;
    }
    return { count, d };
  }, [value]);
  const total = qr.count + 8;
  return (
    <Svg width={size} height={size} viewBox={`0 0 ${total} ${total}`} accessibilityLabel="UPI payment QR code">
      <Rect x={0} y={0} width={total} height={total} fill="#ffffff" />
      <Path d={qr.d} fill="#000000" />
    </Svg>
  );
}

/**
 * Pay by UPI to the owner's UPI ID: scan the QR (or open a UPI app), then send the
 * 12-digit UTR. Credits are added once an admin sees the money arrive.
 */
export function UpiPaySheet({
  visible,
  credits,
  creditPricePaise,
  payee,
  onClose,
  onSubmitted,
}: {
  visible: boolean;
  credits: number;
  creditPricePaise: number;
  payee: { id: string; name: string };
  onClose: () => void;
  /** Called with the server's message after the UTR is accepted. */
  onSubmitted: (message: string) => void;
}) {
  const colors = useColors();
  const dialog = useDialog();
  const [utr, setUtr] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const amountPaise = credits * creditPricePaise;
  const rupees = `₹${(amountPaise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  const link = upiLink(payee, credits, amountPaise);
  const ready = /^\d{12}$/.test(utr);

  // Fresh form each time the sheet opens.
  useEffect(() => {
    if (!visible) return;
    setUtr('');
    setError('');
    setSending(false);
  }, [visible, credits]);

  const copyId = () => {
    Clipboard.setString(payee.id);
    dialog.toast('UPI ID copied', 'success');
  };

  const openUpiApp = async () => {
    setError('');
    try {
      await Linking.openURL(link);
    } catch {
      setError('No UPI app found on this phone. Scan the QR code from another phone.');
      dialog.toast('No UPI app found, scan the QR from another phone', 'warning');
    }
  };

  const submit = async () => {
    if (!ready || sending) return;
    setSending(true);
    setError('');
    try {
      const { message } = await api.claimUpiPayment(credits, utr);
      onSubmitted(message);
    } catch (caught) {
      setError(claimError(caught));
    } finally {
      setSending(false);
    }
  };

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Pay by UPI"
      subtitle={`${credits.toLocaleString('en-IN')} credits · ${rupees}`}
      tall
      footer={
        <View style={{ gap: 8 }}>
          <Button
            title={sending ? 'Sending…' : 'Submit payment details'}
            icon="check"
            onPress={() => void submit()}
            disabled={!ready || sending}
            loading={sending}
            testID="upi-submit"
          />
          <TextBlock size={11} color={colors.mutedForeground} style={{ textAlign: 'center' }}>
            Credits are added as soon as we confirm the payment, usually within a few hours.
          </TextBlock>
        </View>
      }
    >
      <View style={{ paddingHorizontal: 18, gap: 14 }}>
        <View style={[styles.amount, { backgroundColor: colors.muted }]}>
          <TextBlock size={12} weight="semibold" color={colors.mutedForeground}>YOU PAY</TextBlock>
          <TextBlock size={32} weight="bold">{rupees}</TextBlock>
          <TextBlock size={13} color={colors.mutedForeground}>for {credits.toLocaleString('en-IN')} credits · to {payee.name}</TextBlock>
        </View>

        <View style={styles.qrWrap}>
          <View style={[styles.qrFrame, { borderColor: colors.border }]}>
            <QrCode value={link} />
          </View>
          <TextBlock size={12} color={colors.mutedForeground} style={{ textAlign: 'center' }}>Scan with any UPI app (GPay, PhonePe, Paytm, BHIM…)</TextBlock>
        </View>

        <View style={[styles.idRow, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={{ flex: 1, gap: 1 }}>
            <TextBlock size={11} color={colors.mutedForeground}>UPI ID</TextBlock>
            <TextBlock size={15} weight="bold" selectable>{payee.id}</TextBlock>
          </View>
          <Pressable onPress={copyId} accessibilityRole="button" accessibilityLabel="Copy UPI ID" style={({ pressed }) => [styles.copy, { borderColor: colors.primary }, pressed && { opacity: 0.7 }]} testID="upi-copy">
            <Feather name="copy" size={14} color={colors.primary} />
            <TextBlock size={13} weight="semibold" color={colors.primary}>Copy</TextBlock>
          </Pressable>
        </View>

        <Button title="Pay with UPI app" icon="smartphone" variant="outline" onPress={() => void openUpiApp()} testID="upi-open-app" />

        <View style={{ gap: 10 }}>
          {[
            `Pay ${rupees} to ${payee.name}`,
            'Copy the 12-digit UTR / UPI Ref No. from the payment details',
            'Enter it below and tap Submit',
          ].map((text, index) => (
            <View key={text} style={styles.step}>
              <View style={[styles.stepNumber, { backgroundColor: colors.primary }]}>
                <TextBlock size={12} weight="bold" color={colors.primaryForeground}>{String(index + 1)}</TextBlock>
              </View>
              <TextBlock size={13} style={{ flex: 1 }}>{text}</TextBlock>
            </View>
          ))}
        </View>

        <Field
          label="UTR / UPI Ref No."
          value={utr}
          onChangeText={(value) => {
            setError('');
            setUtr(value.replace(/\D/g, '').slice(0, 12));
          }}
          keyboardType="number-pad"
          placeholder="12 digits, e.g. 412345678901"
          maxLength={12}
          hint={utr && !ready ? `${utr.length} of 12 digits` : 'Found under payment details in your UPI app'}
          testID="upi-utr"
        />
        {error ? (
          <View style={[styles.error, { backgroundColor: colors.dangerBackground, borderColor: colors.dangerBorder }]}>
            <Feather name="alert-circle" size={15} color={colors.dangerForeground} />
            <TextBlock size={12} color={colors.dangerForeground} style={{ flex: 1 }}>{error}</TextBlock>
          </View>
        ) : null}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  amount: { borderRadius: 16, padding: 16, alignItems: 'center', gap: 2 },
  qrWrap: { alignItems: 'center', gap: 8 },
  qrFrame: { backgroundColor: '#ffffff', borderWidth: 1, borderRadius: 16, padding: 8 },
  idRow: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10 },
  copy: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 7 },
  step: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  stepNumber: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  error: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, borderWidth: 1, borderRadius: 12, padding: 10 },
});
