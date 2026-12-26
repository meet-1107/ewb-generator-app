import React, { useEffect, useRef } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { router } from 'expo-router';
import { purchaseDraft } from '@/lib/domain';
import { useAppStore } from '@/state/app-store';
import { useFinancialYear } from '@/state/financial-year';
import { useColors } from '@/hooks/useColors';
import { useNewDocument } from '@/hooks/useNewDocument';

/** A new purchase entry, opened in the invoice editor with the party as the seller. The plan is asked when it is saved. */
export default function NewPurchaseRoute() {
  const { business, activeGstin, saveInvoice, isHydrated } = useAppStore();
  const colors = useColors();
  // Today, or 31 March of a past financial year open in the app.
  const { documentDate } = useFinancialYear();
  const created = useRef(false);
  const startNew = useNewDocument(true);

  useEffect(() => {
    if (!isHydrated) return;
    if (!business) {
      router.replace('/setup');
      return;
    }
    if (created.current) return;
    created.current = true;
    void startNew().then(async (waiting) => {
      if (waiting) return router.replace(`/invoice/${waiting}`);
      const purchase = purchaseDraft(business, activeGstin, documentDate);
      await saveInvoice(purchase);
      router.replace(`/invoice/${purchase.id}`);
    });
  }, [activeGstin, business, isHydrated, saveInvoice, startNew, documentDate]);

  return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background }}><ActivityIndicator color={colors.primary} /></View>;
}
