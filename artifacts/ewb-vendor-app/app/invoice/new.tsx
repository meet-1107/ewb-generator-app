import React, { useEffect, useRef } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { OpensOnWebsite } from '@/components/WebsiteBridge';
import { draftForBusiness } from '@/lib/domain';
import { EMBEDDED } from '@/lib/embed';
import { useAppStore } from '@/state/app-store';
import { useFinancialYear } from '@/state/financial-year';
import { useColors } from '@/hooks/useColors';
import { useNewDocument } from '@/hooks/useNewDocument';

/** A new invoice. It opens and can be filled in on every plan: the plan is asked when it is saved (app/invoice/[id]). */
export default function NewInvoiceRoute() {
  return EMBEDDED ? <OpensOnWebsite /> : <NewInvoice />;
}

function NewInvoice() {
  const { templateId } = useLocalSearchParams<{ templateId?: string }>();
  const { business, activeGstin, invoices, ewbs, saveInvoice, isHydrated } = useAppStore();
  const colors = useColors();
  // Today, or 31 March of a past financial year open in the app.
  const { documentDate } = useFinancialYear();
  const created = useRef(false);
  const startNew = useNewDocument(false);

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
      const invoice = draftForBusiness(business, activeGstin, invoices, templateId, ewbs, documentDate);
      await saveInvoice(invoice);
      router.replace(`/invoice/${invoice.id}`);
    });
  }, [activeGstin, business, invoices, ewbs, isHydrated, saveInvoice, startNew, templateId, documentDate]);

  return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background }}><ActivityIndicator color={colors.primary} /></View>;
}
