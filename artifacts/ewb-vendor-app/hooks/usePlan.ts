import { router } from 'expo-router';
import { useDialog } from '@/components/Dialog';
import { ApiError } from '@/lib/api';
import { isGstInvoice, planBlock, planLimit, planUsed, type PlanBlock, type PlanNeed } from '@/lib/plan';
import { sameDocumentType, type Invoice } from '@/lib/domain';
import { useAppStore } from '@/state/app-store';

/**
 * What the account's subscription plan allows (lib/plan), asked before something new is made. The server checks
 * e-way bills, e-invoices and orders again; what it refuses comes back through `handleError`.
 */
export function usePlan() {
  const store = useAppStore();
  const dialog = useDialog();
  const info = store.plan;
  const counts = { invoices: store.invoices, parties: store.parties, products: store.products };

  const show = async (block: PlanBlock) => {
    const open = await dialog.confirm({ title: block.title, message: block.message, confirmLabel: 'See plans', cancelLabel: 'Not now', tone: 'warning', icon: 'award' });
    if (open) router.push('/subscription');
    return open;
  };

  /** Why `more` of it cannot be made now; null when it can. */
  const blockOf = (need: PlanNeed, more = 1) => planBlock(info, need, counts, more);

  /**
   * True when the plan has room. Otherwise a document that is `filled` in already goes straight to the plans, which say
   * why and lead back to it (close a sheet or preview first: the plans open behind it). For the rest the reason comes
   * first, with a way to the plans.
   */
  const allow = async (need: PlanNeed, more = 1, filled = false) => {
    const block = blockOf(need, more);
    if (!block) return true;
    if (filled) {
      router.push({ pathname: '/subscription', params: { view: 'plans', need, more: String(more) } });
      return false;
    }
    await show(block);
    return false;
  };

  /** Before a document is saved, printed or shared: one already counted can always be changed. */
  const allowDocument = async (invoice: Invoice) => {
    const before = store.invoices.find((other) => other.id === invoice.id && !other.unsaved && other.status !== 'draft');
    if (before && (isGstInvoice(before) || !isGstInvoice(invoice))) return true;
    // A delivery challan needs an e-way bill as an invoice does: it can be saved whenever an invoice can.
    if (sameDocumentType(invoice, 'Delivery challan') && !blockOf('invoice')) return true;
    return allow(isGstInvoice(invoice) ? 'invoice' : 'document', 1, true);
  };

  /** "3 of 10 e-way bills used this month", or null when the plan has no limit on them. */
  const usageText = (need: 'ewb' | 'einvoice') => {
    const limit = info ? planLimit(info.plan.limits, need) : null;
    if (!info || !limit) return null;
    const used = Math.min(limit, planUsed(info, need, counts));
    const what = need === 'ewb' ? 'e-way bills' : 'e-invoices';
    return info.plan.id === 'trial' ? `${used} of ${limit} ${what} used in your free trial` : `${used} of ${limit} ${what} used this month`;
  };

  /** Handles plan and portal-login errors from the server. Returns true when it did. */
  const handleError = async (error: unknown) => {
    if (!(error instanceof ApiError)) return false;
    if (['plan_ended', 'plan_feature', 'plan_limit', 'insufficient_credits'].includes(error.code)) {
      void store.refreshPlan();
      await show({ title: error.code === 'plan_ended' ? 'Your plan has ended' : error.code === 'plan_feature' ? 'This is not in your plan' : 'Your plan is full', message: error.message });
      return true;
    }
    if (error.code === 'credentials_missing') {
      const open = await dialog.confirm({ title: 'E-way bill portal login needed', message: error.message, confirmLabel: 'Add login', cancelLabel: 'Not now', tone: 'warning', icon: 'key' });
      if (open) router.push({ pathname: '/ewb-login', params: { gstin: String(error.body.gstin ?? '') } });
      return true;
    }
    return false;
  };

  return { info, counts, blockOf, allow, allowDocument, usageText, handleError };
}
