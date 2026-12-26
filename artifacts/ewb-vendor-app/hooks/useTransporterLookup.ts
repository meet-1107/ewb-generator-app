import { useCallback, useRef } from 'react';
import { useDialog } from '@/components/Dialog';
import { businessNameOf, gstinProblem, transporterIdProblem } from '@/lib/domain';
import { useAppStore } from '@/state/app-store';
import { useGstinVerify } from '@/hooks/useGstinVerify';

export type TransporterFound = { name: string; phone?: string };

/**
 * Fills a transporter's name (and phone) from the 15-character ID typed first:
 * - one used before (saved transporters, earlier invoices) fills in at once;
 * - a GSTIN comes from the GST portal (the usual GSTIN verification);
 * - a TRANSIN from the e-way bill portal (many start with 88) is not on the GST portal and our
 *   provider has no lookup for it: the name is typed the first time and fills in after that.
 * Returns undefined when nothing was looked up (ID not complete, or the same ID again).
 */
export function useTransporterLookup() {
  const store = useAppStore();
  const dialog = useDialog();
  const { verify, verifying } = useGstinVerify();
  const canVerify = store.config?.gstinVerification !== false;
  const last = useRef('');

  const lookup = useCallback(async (raw: string): Promise<TransporterFound | null | undefined> => {
    const id = raw.trim().toUpperCase();
    if (id.length !== 15 || transporterIdProblem(id)) {
      last.current = '';
      return undefined;
    }
    if (last.current === id) return undefined;
    last.current = id;
    const same = (value?: string) => (value ?? '').trim().toUpperCase() === id;
    const saved = store.transporters.find((item) => same(item.transporterId) && item.name.trim());
    if (saved) return { name: saved.name.trim(), phone: saved.phone };
    const used = store.invoices.find((invoice) => same(invoice.transporterId) && invoice.transporterName.trim());
    if (used) return { name: used.transporterName.trim() };
    if (gstinProblem(id)) {
      dialog.toast('This transporter ID (TRANSIN) is not on the GST portal. Type the name once; it fills in next time.', 'default');
      return null;
    }
    if (!canVerify) return null;
    const details = await verify(id, 'transporter');
    return details ? { name: businessNameOf(details) } : null;
  }, [canVerify, dialog, store.invoices, store.transporters, verify]);

  return { lookup, looking: verifying };
}
