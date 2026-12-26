import { useMemo } from 'react';
import { stockMoves } from '@/lib/domain';
import { useAppSelector } from '@/state/app-store';

/** What saved bills did to each product's stock (see stockMoves), worked out again when the invoices change. */
export function useStockMoves() {
  const invoices = useAppSelector((store) => store.invoices);
  return useMemo(() => stockMoves(invoices), [invoices]);
}

/** Whether the subscription plan has stock. The stock already saved is kept when it does not. */
export function useStockInPlan() {
  return useAppSelector((store) => store.plan?.plan.limits.stock ?? true);
}

/**
 * Whether the business keeps stock: false when the plan has no stock, or once Stock is turned off in the product form's
 * settings; then no screen shows stock.
 */
export function useStockOn() {
  const inPlan = useStockInPlan();
  const shown = useAppSelector((store) => !store.business?.productFormHidden?.includes('stock'));
  return inPlan && shown;
}
