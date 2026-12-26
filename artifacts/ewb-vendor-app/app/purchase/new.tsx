import React, { useEffect, useRef } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { router } from 'expo-router';
import { purchaseDraft } from '@/lib/domain';
import { useAppStore } from '@/state/app-store';
import { useFinancialYear } from '@/state/financial-year';
import { useColors } from '@/hooks/useColors';
import { usePlan } from '@/hooks/usePlan';
import { PlanWall } from '@/components/PlanWall';

/** A new purchase entry, opened in the invoice editor with the party as the seller. */
export default function NewPurchaseRoute() {
  const { business, activeGstin, invoices, saveInvoice, removeInvoice, isHydrated } = useAppStore();
  const colors = useColors();
  // Today, or 31 March of a past financial year open in the app.
  const { documentDate } = useFinancialYear();
  const created = useRef(false);
  const block = usePlan().blockOf('document');
  const blocked = Boolean(block);

  useEffect(() => {
    if (!isHydrated) return;
    if (!business) {
      router.replace('/setup');
      return;
    }
    if (created.current || blocked) return;
    created.current = true;
    // An entry left unsaved earlier (app closed mid-way) is discarded.
    for (const stale of invoices.filter((item) => item.unsaved)) void removeInvoice(stale.id);
    const purchase = purchaseDraft(business, activeGstin, documentDate);
    void saveInvoice(purchase).then(() => router.replace(`/invoice/${purchase.id}`));
  }, [activeGstin, business, invoices, isHydrated, saveInvoice, removeInvoice, documentDate, blocked]);

  if (isHydrated && business && block) return <PlanWall title="New purchase" block={block} />;

  return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background }}><ActivityIndicator color={colors.primary} /></View>;
}
