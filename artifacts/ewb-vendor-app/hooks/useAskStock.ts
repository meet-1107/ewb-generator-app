import { useCallback } from 'react';
import { useDialog } from '@/components/Dialog';
import { takesStock, type Invoice } from '@/lib/domain';
import { useAppStore } from '@/state/app-store';
import { useStockOn } from '@/state/stock';

const TAKE_OUT = 'Yes, take out of stock';
const KEEP = 'No, keep my stock as it is';

/**
 * Asks, before a sale is saved, whether its goods come out of the stock. Resolves to the invoices with the answer
 * (`keepStock`), or null when the question was closed. Not asked while Stock is turned off in the product form's
 * settings, or when nothing would leave the stock (services, typed lines, an invoice made from a challan).
 */
export function useAskStock() {
  const dialog = useDialog();
  const { products, invoices } = useAppStore();
  const stockOn = useStockOn();
  return useCallback(async (sales: Invoice[]): Promise<Invoice[] | null> => {
    if (!stockOn) return sales;
    const affected = new Set(sales.filter((invoice) => takesStock(invoice, products, invoices)).map((invoice) => invoice.id));
    let keep = false;
    if (affected.size) {
      const answer = await dialog.prompt({
        title: 'Take these goods out of your stock?',
        message: 'Choose No if they did not come from your stock. To change this later, edit the invoice and save it again.',
        choices: [TAKE_OUT, KEEP],
        defaultChoice: sales.every((invoice) => !affected.has(invoice.id) || invoice.keepStock) ? KEEP : TAKE_OUT,
        confirmLabel: 'Continue',
      });
      if (!answer) return null;
      keep = answer.choice === KEEP;
    }
    return sales.map((invoice) => ({ ...invoice, keepStock: (affected.has(invoice.id) && keep) || undefined }));
  }, [dialog, invoices, products, stockOn]);
}
