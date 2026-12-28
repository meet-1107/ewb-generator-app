import React, { useEffect, useMemo, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Card, Columns, Divider, EmptyState, Field, KeyValue, ListRow, ScreenHeader, Sheet, StatusPill, TextBlock, WIDE_BODY } from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { usePdfActions } from '@/hooks/usePdfActions';
import { ORDER_PILL } from '@/components/OrderList';
import { useColors } from '@/hooks/useColors';
import { useWide } from '@/hooks/useWide';
import { firmFor, firmOrMain, formatDate, formatInr, formatQuantity, logoFor, stateForGstin, today } from '@/lib/domain';
import { orderHtml } from '@/lib/documents';
import { ORDER_DOCUMENTS, invoiceFromOrder, orderBuyer, orderLineText, orderMobile, orderState, orderTotals, perPackOf, withCount } from '@/lib/orders';
import { useAppStore } from '@/state/app-store';

const DOCUMENT_HINTS: Record<(typeof ORDER_DOCUMENTS)[number], string> = {
  'Proforma invoice': 'A quote for the customer to confirm or pay first',
  'Tax invoice': 'The bill with GST',
  'Bill of supply': 'A bill without GST (composition, or exempt goods)',
  'Delivery challan': 'Sends the goods without a bill',
};

/**
 * One order from the catalogue link: who sent it, what they want (in packs and units), and their note.
 * Convert makes it a proforma invoice, tax invoice, bill of supply or delivery challan, opened to check and
 * save as any new invoice; until it is saved the order stays open. Opening a new order marks it seen.
 */
export default function OrderScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const wide = useWide();
  const store = useAppStore();
  const dialog = useDialog();
  const pdf = usePdfActions();
  const [converting, setConverting] = useState(false);
  /** The firm the document is made in (Convert asks; another firm than the one chosen now switches the app to it). */
  const [convertFirm, setConvertFirm] = useState('');
  /** The item being changed (its place in the order), and the count typed for it. */
  const [editing, setEditing] = useState<number | null>(null);
  const [countText, setCountText] = useState('');
  const [countError, setCountError] = useState('');
  const order = store.orders.find((item) => item.id === id);
  const state = order ? orderState(order, store.invoices) : 'open';
  const made = order?.invoiceId ? store.invoices.find((invoice) => invoice.id === order.invoiceId && !invoice.unsaved) : undefined;
  const totals = useMemo(() => (order?.rates ? orderTotals(order) : null), [order]);

  const { saveOrder, syncNow } = store;
  useEffect(() => {
    if (order?.status === 'new') void saveOrder({ ...order, status: 'seen' });
  }, [order, saveOrder]);

  // Opened from a notification before the order synced: fetched once, not polled.
  const [looking, setLooking] = useState(!order);
  useEffect(() => {
    if (order) return;
    let live = true;
    setLooking(true);
    void syncNow().finally(() => { if (live) setLooking(false); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (!order && looking) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.background }}>
        <ScreenHeader title="Order" />
        <View style={{ padding: 18 }}>
          <Card><EmptyState icon="shopping-bag" title="Getting the order" body="Fetching it from your account. This takes a moment." /></Card>
        </View>
      </View>
    );
  }

  if (!order) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.background }}>
        <ScreenHeader title="Order" />
        <View style={{ padding: 18 }}>
          <Card><EmptyState icon="shopping-bag" title="Order not found" body="It may not have reached this phone yet. Open Customer orders and pull down to refresh." action={<Button title="Customer orders" icon="list" onPress={() => router.replace('/my-orders')} />} /></Card>
        </View>
      </View>
    );
  }

  const customer = order.customer;
  const pill = ORDER_PILL[state];
  const place = [customer.state || (customer.gstin ? stateForGstin(customer.gstin)?.name : ''), customer.pincode].filter(Boolean).join(' - ');

  // The business's firms (GSTINs); Convert offers them, starting with the firm the order came to.
  const business = store.business;
  const ownFirms = business ? [...new Set([business.gstin, ...(business.gstRegistrations ?? []).map((item) => item.gstin)].map((gstin) => gstin.trim().toUpperCase()).filter(Boolean))] : [];
  const activeFirm = firmOrMain(store.activeGstin, business);
  const orderFirm = ownFirms.includes((order.firmGstin ?? '').trim().toUpperCase()) ? order.firmGstin.trim().toUpperCase() : activeFirm;
  const firmName = (gstin: string) => (business ? firmFor(business, gstin).name : '') || gstin;
  const sellFrom = convertFirm || orderFirm;
  // The order as a PDF to keep or send, headed by the firm it came to.
  const orderPdf = () => orderHtml(order, { ...(business ? firmFor(business, orderFirm) : { name: '', address: '', state: '', pincode: '' }), gstin: orderFirm, logo: logoFor(business, orderFirm)?.dataUri });
  // The file is named after the order and the customer: "Order-12-Sharma Traders.pdf".
  const pdfLabel = `Order-${order.number}-${orderBuyer(order)}`;
  const openConvert = () => {
    setConvertFirm(orderFirm);
    setConverting(true);
  };

  const convert = async (documentType: string) => {
    if (!business) return;
    setConverting(false);
    const invoice = invoiceFromOrder(order, { business, activeGstin: store.activeGstin, invoices: store.invoices, ewbs: store.ewbs, products: store.products, documentType, invoiceDate: today(), sellerGstin: sellFrom });
    // Made in another firm than the one chosen now: the app moves to that firm with it.
    if (sellFrom && sellFrom !== activeFirm) {
      await store.setActiveGstin(sellFrom);
      dialog.toast(`Switched to ${firmName(sellFrom)}`);
    }
    await store.saveInvoice(invoice);
    await saveOrder({ ...order, status: order.status === 'new' ? 'seen' : order.status, invoiceId: invoice.id, documentType, convertedAt: new Date().toISOString() });
    router.push(`/invoice/${invoice.id}`);
  };

  const reject = async () => {
    const ok = await dialog.confirm({ title: `Reject order #${order.number}?`, message: 'It moves to Rejected. The customer is not told; call or message them if needed.', confirmLabel: 'Reject', tone: 'danger', icon: 'x-circle' });
    if (ok) {
      await saveOrder({ ...order, status: 'rejected' });
      dialog.toast('Order rejected');
    }
  };
  const reopen = () => void saveOrder({ ...order, status: 'seen' });

  // The items can be changed until the order is made into a document (or rejected): a quantity, or an item taken off.
  const editable = state !== 'converted' && state !== 'rejected';
  const editLine = editing !== null ? order.lines[editing] : undefined;
  const openLine = (index: number) => {
    const line = order.lines[index];
    if (!line) return;
    setEditing(index);
    setCountText(formatQuantity(line.count).replace(/,/g, ''));
    setCountError('');
  };
  const typedCount = Number(countText.replace(/,/g, '').trim());
  const countProblem = (line: { pack?: string }) => {
    if (!countText.trim() || !Number.isFinite(typedCount) || typedCount <= 0) return line.pack ? `Enter how many ${line.pack}, 1 or more.` : 'Enter a quantity more than 0.';
    if (line.pack && !Number.isInteger(typedCount)) return `Enter a whole number of ${line.pack}.`;
    if (typedCount > 1_000_000) return 'Enter a smaller quantity.';
    return '';
  };
  const saveLine = async () => {
    if (editing === null || !editLine) return;
    const problem = countProblem(editLine);
    if (problem) {
      setCountError(problem);
      return;
    }
    const count = editLine.pack ? typedCount : Math.round(typedCount * 1000) / 1000;
    setEditing(null);
    if (count === editLine.count) return;
    await saveOrder({ ...order, lines: order.lines.map((line, index) => (index === editing ? withCount(line, count) : line)), editedAt: new Date().toISOString() });
    dialog.toast('Quantity changed', 'success');
  };
  const removeLine = async () => {
    if (editing === null || !editLine) return;
    if (order.lines.length === 1) {
      await dialog.alert({ title: 'An order needs one item', message: 'This is its only item. To drop the whole order, tap Reject.', tone: 'warning' });
      return;
    }
    const ok = await dialog.confirm({ title: `Remove ${editLine.name}?`, message: 'It comes off this order. The customer is not told.', confirmLabel: 'Remove', tone: 'danger', icon: 'trash-2' });
    if (!ok) return;
    const removed = editing;
    setEditing(null);
    await saveOrder({ ...order, lines: order.lines.filter((_, index) => index !== removed), editedAt: new Date().toISOString() });
    dialog.toast('Item removed');
  };
  const deleteOrder = async () => {
    const madeName = made ? `${made.documentType || 'Tax invoice'} ${made.invoiceNumber}`.trim() : '';
    const ok = await dialog.confirm({
      title: `Delete order #${order.number}?`,
      message: `It is removed from Customer orders on all your devices and cannot be brought back.${madeName ? ` ${madeName} made from it stays.` : ''}`,
      confirmLabel: 'Delete',
      tone: 'danger',
      icon: 'trash-2',
    });
    if (!ok) return;
    // Leave first: deleted while still open, the screen would show "Order not found".
    if (router.canGoBack()) router.back();
    else router.replace('/my-orders');
    await store.removeOrder(order.id);
    dialog.toast('Order deleted');
  };
  const markDone = async () => {
    await saveOrder({ ...order, status: 'done' });
    dialog.toast('Marked done', 'success');
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader title={`Order #${order.number}`} subtitle={`${formatDate(order.createdAt, true)} · from your catalogue link`} right={<StatusPill label={pill.label} tone={pill.tone} />} />
      <ScrollView contentContainerStyle={[styles.body, wide && WIDE_BODY, { paddingBottom: insets.bottom + 120 }]}>
        <Columns left={<>
        {made ? (
          <Card style={styles.flush}>
            <ListRow icon="file-text" title={`${made.documentType || 'Tax invoice'} ${made.invoiceNumber}`.trim()} detail="Made from this order" onPress={() => router.push(`/invoice/${made.id}`)} testID="order-made" />
          </Card>
        ) : null}

        <Card>
          <TextBlock size={12} weight="bold" color={colors.mutedForeground}>CUSTOMER</TextBlock>
          {order.via === 'link' ? <View style={{ flexDirection: 'row' }}><StatusPill tone="amber" icon="alert-triangle" label="Not in your Parties: check before you send goods" /></View> : null}
          <TextBlock size={17} weight="bold" selectable>{orderBuyer(order)}</TextBlock>
          {customer.firmName?.trim() ? <TextBlock size={14} selectable>{customer.name}</TextBlock> : null}
          <KeyValue label="Mobile" value={orderMobile(order)} />
          {customer.gstin ? <KeyValue label="GSTIN" value={customer.gstin} mono /> : null}
          {customer.address ? <TextBlock size={13} color={colors.mutedForeground} selectable>{customer.address}</TextBlock> : null}
          {place ? <TextBlock size={13} color={colors.mutedForeground}>{place}</TextBlock> : null}
          <View style={styles.row}>
            <View style={{ flex: 1 }}><Button title="Call" icon="phone" variant="outline" size="sm" onPress={() => void Linking.openURL(`tel:+91${customer.mobile}`)} testID="order-call" /></View>
            <View style={{ flex: 1 }}><Button title="WhatsApp" icon="message-circle" variant="outline" size="sm" onPress={() => void Linking.openURL(`https://wa.me/91${customer.mobile}`)} testID="order-whatsapp" /></View>
          </View>
        </Card>
        </>} right={<>
        <Card style={styles.flush}>
          <View style={styles.cardHead}>
            <TextBlock size={12} weight="bold" color={colors.mutedForeground}>{`${order.lines.length} ITEM${order.lines.length === 1 ? '' : 'S'}${order.editedAt ? ' · CHANGED BY YOU' : ''}`}</TextBlock>
            {editable ? <TextBlock size={12} color={colors.mutedForeground}>Tap an item to change its quantity or remove it.</TextBlock> : null}
          </View>
          {order.lines.map((line, index) => (
            <React.Fragment key={`${line.productId}-${line.variantId ?? ''}-${line.pack ?? ''}`}>
              {index ? <Divider inset={18} /> : null}
              <Pressable onPress={() => openLine(index)} disabled={!editable} accessibilityRole={editable ? 'button' : undefined} accessibilityLabel={editable ? `Change ${line.name}` : undefined} style={({ pressed }) => [styles.line, pressed && { backgroundColor: colors.muted }]} testID={`order-line-${index}`}>
                <View style={{ flex: 1, gap: 2 }}>
                  <TextBlock size={14} weight="semibold">{line.name}</TextBlock>
                  {line.variant || line.itemCode ? <TextBlock size={12} color={colors.mutedForeground}>{[line.variant, line.itemCode].filter(Boolean).join(' · ')}</TextBlock> : null}
                  <TextBlock size={14} weight="medium" color={colors.primary}>{orderLineText(line)}</TextBlock>
                  {line.ordered !== undefined && line.ordered !== line.count ? <TextBlock size={12} color={colors.mutedForeground}>{`Customer ordered ${formatQuantity(line.ordered)} ${line.pack ?? line.unit}`}</TextBlock> : null}
                </View>
                {order.rates && line.ratePaise ? (
                  <View style={{ alignItems: 'flex-end', gap: 2 }}>
                    <TextBlock size={13} weight="semibold">{formatInr(Math.round(line.quantity * line.ratePaise))}</TextBlock>
                    <TextBlock size={11} color={colors.mutedForeground}>{`${formatInr(line.ratePaise)}/${line.unit}${line.rateIncludesTax ? ' incl. GST' : ''}`}</TextBlock>
                  </View>
                ) : null}
                {editable ? <Feather name="edit-2" size={16} color={colors.mutedForeground} style={{ alignSelf: 'center' }} /> : null}
              </Pressable>
            </React.Fragment>
          ))}
          {totals && totals.total ? (
            <View style={[styles.totals, { borderColor: colors.border }]}>
              <KeyValue label="Amount" value={formatInr(totals.taxable)} />
              <KeyValue label="GST" value={formatInr(totals.tax)} />
              <KeyValue label="Total (approx.)" value={formatInr(totals.total)} strong />
              <TextBlock size={11} color={colors.mutedForeground}>At the rates the customer saw. The bill uses your rates and discounts as saved now.</TextBlock>
            </View>
          ) : null}
        </Card>

        {order.note ? (
          <Card>
            <TextBlock size={12} weight="bold" color={colors.mutedForeground}>NOTE FROM THE CUSTOMER</TextBlock>
            <TextBlock size={14} selectable>{order.note}</TextBlock>
          </Card>
        ) : null}

        <View style={styles.row}>
          <View style={{ flex: 1 }}><Button title="Download PDF" icon="download" variant="outline" onPress={() => void pdf.download(orderPdf(), pdfLabel)} testID="order-pdf-download" /></View>
          {Platform.OS === 'web' ? null : <View style={{ flex: 1 }}><Button title="Share PDF" icon="share-2" variant="outline" onPress={() => void pdf.share(orderPdf(), pdfLabel)} testID="order-pdf-share" /></View>}
        </View>

        {state === 'rejected' || state === 'done' ? (
          <Button title="Reopen order" icon="rotate-ccw" variant="outline" onPress={reopen} testID="order-reopen" />
        ) : (
          <View style={styles.row}>
            {state !== 'converted' ? <View style={{ flex: 1 }}><Button title="Mark done" icon="check" variant="outline" onPress={() => void markDone()} testID="order-done" /></View> : null}
            <View style={{ flex: 1 }}><Button title="Reject" icon="x" variant="outline" onPress={() => void reject()} testID="order-reject" /></View>
          </View>
        )}
        <Button title="Delete order" icon="trash-2" variant="ghost" onPress={() => void deleteOrder()} testID="order-delete" />
        </>} />
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: insets.bottom + 12, borderColor: colors.border, backgroundColor: colors.elevated }]}>
        <Button title={made ? 'Convert again' : 'Convert to invoice or challan'} icon="file-plus" variant={made ? 'outline' : 'primary'} onPress={openConvert} disabled={state === 'rejected'} style={wide ? { width: 380, alignSelf: 'flex-end' } : undefined} testID="order-convert" />
      </View>

      <Sheet
        visible={editing !== null}
        onClose={() => setEditing(null)}
        title={editLine ? `Change ${[editLine.name, editLine.variant].filter(Boolean).join(' ')}` : 'Change item'}
        subtitle={editLine?.pack ? `${formatQuantity(perPackOf(editLine))} ${editLine.unit} in each ${editLine.pack}` : undefined}
        footer={<View style={{ flexDirection: 'row', gap: 10 }}>
          <Button title="Remove item" icon="trash-2" variant="danger" onPress={() => void removeLine()} style={{ flex: 1 }} testID="order-line-remove" />
          <Button title="Save" icon="check" onPress={() => void saveLine()} style={{ flex: 1 }} testID="order-line-save" />
        </View>}
      >
        {editLine ? (
          <View style={{ paddingHorizontal: 18, gap: 12 }}>
            <Field
              label={editLine.pack ? `How many ${editLine.pack}` : `Quantity (${editLine.unit})`}
              value={countText}
              onChangeText={(value) => { setCountText(value); setCountError(''); }}
              keyboardType={editLine.pack ? 'number-pad' : 'decimal-pad'}
              error={countError}
              hint={editLine.pack && !countProblem(editLine) ? `${formatQuantity(Math.round(typedCount * perPackOf(editLine) * 1000) / 1000)} ${editLine.unit} in all` : editLine.ordered !== undefined ? `Customer ordered ${formatQuantity(editLine.ordered)} ${editLine.pack ?? editLine.unit}` : undefined}
              testID="order-line-count"
            />
          </View>
        ) : null}
      </Sheet>

      <Sheet visible={converting} onClose={() => setConverting(false)} title="Convert to" subtitle="Opens a new document with this customer and these items, to check and save.">
        {ownFirms.length > 1 ? (
          <View style={{ paddingHorizontal: 18, gap: 8, paddingBottom: 4 }}>
            <TextBlock size={12} weight="bold" color={colors.mutedForeground}>MAKE IT IN WHICH FIRM?</TextBlock>
            <Card style={styles.flush}>
              {ownFirms.map((gstin, index) => (
                <React.Fragment key={gstin}>
                  {index ? <Divider inset={64} /> : null}
                  <ListRow
                    icon="briefcase"
                    title={firmName(gstin)}
                    lines={[gstin, gstin === orderFirm ? "This order's firm" : gstin === activeFirm ? 'Selected now' : '']}
                    onPress={() => setConvertFirm(gstin)}
                    right={<Feather name={sellFrom === gstin ? 'check-circle' : 'circle'} size={20} color={sellFrom === gstin ? colors.primary : colors.border} />}
                    testID={`order-firm-${gstin}`}
                  />
                </React.Fragment>
              ))}
            </Card>
            {sellFrom !== activeFirm ? <TextBlock size={12} color={colors.mutedForeground}>{`The app switches to ${firmName(sellFrom)} to make it.`}</TextBlock> : null}
            <TextBlock size={12} weight="bold" color={colors.mutedForeground} style={{ marginTop: 6 }}>DOCUMENT</TextBlock>
          </View>
        ) : null}
        <View style={{ paddingHorizontal: 6 }}>
          {ORDER_DOCUMENTS.map((documentType) => (
            <ListRow key={documentType} icon={documentType === 'Delivery challan' ? 'truck' : 'file-text'} title={documentType} detail={DOCUMENT_HINTS[documentType]} onPress={() => void convert(documentType)} testID={`order-convert-${documentType.split(' ')[0]!.toLowerCase()}`} />
          ))}
        </View>
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: 18, gap: 14 },
  flush: { padding: 0, gap: 0, overflow: 'hidden' },
  row: { flexDirection: 'row', gap: 10, marginTop: 4 },
  cardHead: { paddingHorizontal: 18, paddingTop: 14, paddingBottom: 8 },
  line: { flexDirection: 'row', gap: 12, paddingHorizontal: 18, paddingVertical: 12 },
  totals: { paddingHorizontal: 18, paddingVertical: 12, gap: 6, borderTopWidth: 1 },
  footer: { paddingHorizontal: 18, paddingTop: 12, borderTopWidth: 1 },
});
