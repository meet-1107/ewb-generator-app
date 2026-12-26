import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Chip, Field, IconButton, MoneyField, Segmented, SelectField, TextBlock } from '@/components/AppUI';
import { useColors } from '@/hooks/useColors';
import { CHARGE_NAMES, chargeTax, formatInr, GST_RATES, paiseToInput, parseRupees, roundPaise, uid, type Invoice, type InvoiceCharge } from '@/lib/domain';

const rateOptions = GST_RATES.map((rate) => ({ value: String(rate), label: `${rate}%` }));

/**
 * Additional charges (freight, packing, labour…), each with its own GST rate, and a cash discount taken off the
 * taxable value before GST. Charges add to the taxable value; GST is charged on the value after the discount.
 */
export function InvoiceCharges({ invoice, subtotal, onChange }: {
  invoice: Pick<Invoice, 'lines' | 'charges' | 'cashDiscountPaise' | 'cashDiscountPercent'>;
  /** Goods + charges before the cash discount and GST (what a percent discount is taken from). */
  subtotal: number;
  onChange: (changes: Partial<Invoice>) => void;
}) {
  const colors = useColors();
  const charges = invoice.charges ?? [];
  const [mode, setMode] = useState<'amount' | 'percent'>(Number(invoice.cashDiscountPercent) > 0 ? 'percent' : 'amount');
  const [percentText, setPercentText] = useState(Number(invoice.cashDiscountPercent) > 0 ? String(invoice.cashDiscountPercent) : '');
  const [amountText, setAmountText] = useState(Number(invoice.cashDiscountPaise) > 0 ? paiseToInput(Number(invoice.cashDiscountPaise)) : '');

  // Freight or packing for goods usually takes the goods' GST rate: start from the highest rate on the invoice.
  const defaultRate = invoice.lines.reduce((max, line) => (line.description.trim() ? Math.max(max, line.taxRate) : max), 0) || 18;
  const update = (id: string, changes: Partial<InvoiceCharge>) => onChange({ charges: charges.map((charge) => (charge.id === id ? { ...charge, ...changes } : charge)) });
  // A new charge only once every charge has its amount: tapping the chips again and again piled up empty
  // charge cards (each with its own fields), which made the invoice screen slow and could hang the app.
  const pendingIndex = charges.findIndex((charge) => !(charge.amountPaise > 0));
  const pending = pendingIndex >= 0 ? charges[pendingIndex] : undefined;
  const add = (name: string) => {
    if (pending) return;
    onChange({ charges: [...charges, { id: uid(), name: name === 'Other charges' ? '' : name, amountPaise: 0, taxRate: defaultRate }] });
  };
  const remove = (id: string) => onChange({ charges: charges.filter((charge) => charge.id !== id) });

  const switchMode = (next: 'amount' | 'percent') => {
    setMode(next);
    if (next === 'amount') { setPercentText(''); onChange({ cashDiscountPercent: 0 }); }
    else { setAmountText(''); onChange({ cashDiscountPaise: 0 }); }
  };
  const percent = Number(invoice.cashDiscountPercent) || 0;
  const percentPaise = percent > 0 ? roundPaise((subtotal * Math.min(percent, 100)) / 100) : 0;

  return (
    <View style={{ gap: 14 }}>
      <TextBlock size={12} color={colors.mutedForeground} style={{ lineHeight: 17 }}>Freight, packing, labour and other charges, each with its GST rate. They add to the taxable value.</TextBlock>
      {charges.map((charge, index) => (
        <View key={charge.id} style={[styles.charge, { borderColor: colors.border, backgroundColor: colors.card }]}>
          <View style={styles.row}>
            <View style={{ flex: 1 }}>
              <Field label={`Charge ${index + 1}`} value={charge.name} onChangeText={(name) => update(charge.id, { name })} placeholder="Freight, packing, labour…" autoCapitalize="words" testID={`charge-name-${index}`} />
            </View>
            <View style={{ paddingTop: 26 }}><IconButton icon="trash-2" onPress={() => remove(charge.id)} accessibilityLabel={`Remove ${charge.name || 'charge'}`} color={colors.dangerForeground} /></View>
          </View>
          <View style={styles.row}>
            <View style={{ flex: 1.3 }}><MoneyField label="Amount" paise={charge.amountPaise} onChange={(amountPaise) => update(charge.id, { amountPaise })} /></View>
            <View style={{ flex: 1 }}><SelectField label="GST" value={String(charge.taxRate)} placeholder="18%" title="GST on this charge" options={rateOptions} onSelect={(rate) => update(charge.id, { taxRate: Number(rate) })} /></View>
          </View>
          {charge.amountPaise > 0 ? <TextBlock size={11} color={colors.mutedForeground}>+ {formatInr(chargeTax(charge))} GST = {formatInr(charge.amountPaise + chargeTax(charge))}</TextBlock> : null}
        </View>
      ))}
      {pending ? (
        <View style={[styles.wait, { backgroundColor: colors.muted }]} testID="charge-wait">
          <TextBlock size={13} color={colors.mutedForeground} style={{ lineHeight: 18 }}>{`Enter the amount for ${pending.name.trim() || `Charge ${pendingIndex + 1}`} first. Then you can add another charge.`}</TextBlock>
        </View>
      ) : (
        <View style={{ gap: 8 }}>
          <TextBlock size={13} weight="semibold">{charges.length ? 'Add another charge' : 'Add a charge'}</TextBlock>
          <View style={styles.chips}>
            {CHARGE_NAMES.map((name) => <Chip key={name} label={name} icon="plus" selected={false} onPress={() => add(name)} />)}
          </View>
        </View>
      )}

      <View style={[styles.divider, { backgroundColor: colors.border }]} />
      <View style={{ gap: 8 }}>
        <TextBlock size={13} weight="semibold">Cash discount</TextBlock>
        <Segmented options={[{ label: '₹ Amount', value: 'amount' }, { label: '% Percent', value: 'percent' }]} value={mode} onChange={switchMode} />
        {/* One input for both modes: swapping inputs while one is focused sends Android's focus (and the scroll) to the next field. */}
        <Field
          label={mode === 'amount' ? 'Discount amount' : 'Discount %'}
          value={mode === 'amount' ? amountText : percentText}
          onChangeText={(value) => {
            if (mode === 'amount') {
              const text = value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1').replace(/(\.\d{0,2}).*/, '$1');
              setAmountText(text);
              onChange({ cashDiscountPaise: parseRupees(text), cashDiscountPercent: 0 });
            } else {
              const text = value.replace(/[^0-9.]/g, '').slice(0, 5);
              setPercentText(text);
              onChange({ cashDiscountPercent: Math.min(Number(text) || 0, 100), cashDiscountPaise: 0 });
            }
          }}
          placeholder={mode === 'amount' ? '0.00' : '2'}
          keyboardType="decimal-pad"
          hint={mode === 'percent' && percentPaise ? `${formatInr(percentPaise)} off the taxable value, before GST. GST is charged on the amount after the discount.` : 'Taken off the taxable value, before GST. GST is charged on the amount after the discount.'}
          testID="cash-discount"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  charge: { borderWidth: 1, borderRadius: 14, padding: 12, gap: 10 },
  row: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  divider: { height: 1 },
  wait: { borderRadius: 12, padding: 12 },
});
