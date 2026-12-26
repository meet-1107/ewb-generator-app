import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { draftForBusiness, nextNumberForSeller } from '@/lib/domain';
import { useAppStore } from '@/state/app-store';
import { useFinancialYear } from '@/state/financial-year';
import { useColors } from '@/hooks/useColors';
import { usePlan } from '@/hooks/usePlan';
import { PlanWall } from '@/components/PlanWall';

/** What opens when the GST invoices of the plan are used up; the user can choose another type in the editor. */
const OTHER_TYPE = 'Proforma invoice';

export default function NewInvoiceRoute() {
  const { templateId } = useLocalSearchParams<{ templateId?: string }>();
  const { business, activeGstin, invoices, ewbs, saveInvoice, removeInvoice, isHydrated } = useAppStore();
  const colors = useColors();
  // Today, or 31 March of a past financial year open in the app.
  const { documentDate } = useFinancialYear();
  const created = useRef(false);
  // Plan ended: nothing new. GST invoices used up (free trial): a proforma invoice or challan can still be made.
  const plan = usePlan();
  const ended = plan.blockOf('document');
  const used = plan.blockOf('invoice');
  const [other, setOther] = useState(false);
  // Once the invoice is made here, the screen only hands over to the editor.
  const block = created.current ? null : ended ?? (other ? null : used);
  const blocked = Boolean(block);

  useEffect(() => {
    if (!isHydrated) return;
    if (!business) {
      router.replace('/setup');
      return;
    }
    if (created.current || blocked) return;
    created.current = true;
    // A new invoice left unsaved earlier (app closed mid-way) is discarded.
    for (const stale of invoices.filter((item) => item.unsaved)) void removeInvoice(stale.id);
    const draft = draftForBusiness(business, activeGstin, invoices, templateId, ewbs, documentDate);
    const invoice = other ? { ...draft, documentType: OTHER_TYPE, invoiceNumber: nextNumberForSeller(invoices, draft.sellerGstin, ewbs, OTHER_TYPE, draft.invoiceDate) } : draft;
    void saveInvoice(invoice).then(() => router.replace(`/invoice/${invoice.id}`));
  }, [activeGstin, business, invoices, ewbs, isHydrated, saveInvoice, removeInvoice, templateId, documentDate, blocked, other]);

  if (isHydrated && business && block) return <PlanWall title="New invoice" block={block} continueLabel={ended ? undefined : 'Proforma invoice or challan'} onContinue={() => setOther(true)} />;

  return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background }}><ActivityIndicator color={colors.primary} /></View>;
}
