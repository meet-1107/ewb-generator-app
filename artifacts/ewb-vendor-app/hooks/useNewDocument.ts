import { useDialog } from '@/components/Dialog';
import { isPurchase } from '@/lib/domain';
import { useAppStore } from '@/state/app-store';

/**
 * Before a blank invoice (or purchase) is opened: one filled in earlier that the plan had no room for (planWait) can be
 * gone on with; its id is returned then. Any other left unsaved (app closed mid-way) is discarded.
 */
export function useNewDocument(purchase: boolean) {
  const { invoices, removeInvoice } = useAppStore();
  const dialog = useDialog();
  return async (): Promise<string | null> => {
    const unsaved = invoices.filter((item) => item.unsaved);
    const waiting = unsaved.find((item) => item.planWait && isPurchase(item) === purchase);
    if (waiting) {
      const name = (purchase ? waiting.sellerName : waiting.buyerName).trim();
      const go = await dialog.confirm({
        title: purchase ? 'Go on with the purchase you filled in?' : 'Go on with the invoice you filled in?',
        message: name ? `It is for ${name} and is not saved yet.` : 'It is not saved yet.',
        confirmLabel: 'Go on with it',
        cancelLabel: 'Start a new one',
        icon: 'file-text',
      });
      if (go) return waiting.id;
    }
    for (const stale of unsaved) if (!stale.planWait || stale.id === waiting?.id) void removeInvoice(stale.id);
    return null;
  };
}
