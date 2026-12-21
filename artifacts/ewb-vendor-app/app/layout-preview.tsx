import React, { useMemo, useState } from 'react';
import { View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, ColorField, ScreenHeader } from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { HtmlPreview } from '@/components/HtmlPreview';
import { useColors } from '@/hooks/useColors';
import { businessAccent, draftForBusiness, INVOICE_COLORS, invoiceAccent, layoutOf, newLine, type Business, type Invoice } from '@/lib/domain';
import { invoiceBrand, invoiceHtml, previewHtml } from '@/lib/documents';
import { useAppStore, useScopedRecords } from '@/state/app-store';

const PAPER_GREY = '#dfe3dc';

/** A made-up invoice for a business with none yet, so a layout can still be seen. Never saved. */
function sampleInvoice(business: Business, gstin: string, templateId: string): Invoice {
  const draft = draftForBusiness(business, gstin, [], templateId);
  const line = (description: string, hsn: string, quantity: number, ratePaise: number) => ({ ...newLine(templateId), description, hsn, quantity: String(quantity), unitPricePaise: ratePaise, taxablePaise: quantity * ratePaise });
  return {
    ...draft,
    invoiceNumber: 'SAMPLE-1',
    buyerName: 'Sample customer',
    buyerAddress: 'Customer address',
    buyerState: draft.sellerState,
    lines: [line('Sample product', '7323', 10, 25_000), line('Another product', '3923', 4, 120_000)],
  };
}

/**
 * Invoice layout preview, opened from Account → Invoice layout: your latest sales invoice (a sample one
 * when there is none) in the layout tapped there, in the colour picked here. Nothing changes until Save;
 * then every sales invoice prints in this layout and colour.
 */
export default function LayoutPreviewScreen() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const store = useAppStore();
  const records = useScopedRecords();
  const dialog = useDialog();
  const business = store.business;
  const layout = layoutOf(id);
  const [color, setColor] = useState(businessAccent(business));
  const [busy, setBusy] = useState(false);

  const shown = useMemo(() => {
    const sales = [...records.invoices].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const latest = sales.find((invoice) => invoice.documentType === 'Tax invoice') ?? sales[0];
    if (latest) return { invoice: latest, sample: false };
    return business ? { invoice: sampleInvoice(business, store.activeGstin, layout.id), sample: true } : null;
  }, [records.invoices, business, store.activeGstin, layout.id]);

  const html = useMemo(
    () => (shown ? previewHtml(invoiceHtml({ ...shown.invoice, templateId: layout.id, accentColor: color }, invoiceBrand(business, shown.invoice.sellerGstin))) : ''),
    [shown, layout.id, color, business],
  );

  const inUse = layout.id === layoutOf(business?.defaultTemplateId).id && color === businessAccent(business);

  const save = async () => {
    if (!business) return;
    setBusy(true);
    try {
      await store.saveBusiness({ ...business, defaultTemplateId: layout.id, defaultAccentColor: color });
      dialog.toast('Invoice layout saved. Your invoices now print in it.', 'success');
      if (router.canGoBack()) router.back();
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader title={layout.name} subtitle={shown?.sample ? 'A sample invoice in this layout' : `Your invoice ${shown?.invoice.invoiceNumber ?? ''} in this layout`} />
      <View style={{ flex: 1, backgroundColor: PAPER_GREY }}>{html ? <HtmlPreview html={html} background={PAPER_GREY} /> : null}</View>
      <View style={{ paddingHorizontal: 18, paddingTop: 12, paddingBottom: insets.bottom + 12, gap: 12, borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.elevated }}>
        <ColorField label="Invoice colour" value={color} layoutColor={invoiceAccent({ templateId: layout.id })} options={INVOICE_COLORS} onSelect={setColor} testID="preview-colour" />
        <Button title={inUse ? 'Your current layout' : 'Save this layout'} icon="check" onPress={() => void save()} disabled={inUse || busy} loading={busy} testID="layout-save" />
      </View>
    </View>
  );
}
