import { useMemo } from 'react';
import { stockMoves } from '@/lib/domain';
import { useAppSelector } from '@/state/app-store';

/** What saved bills did to each product's stock (see stockMoves), worked out again when the invoices change. */
export function useStockMoves() {
  const invoices = useAppSelector((store) => store.invoices);
  return useMemo(() => stockMoves(invoices), [invoices]);
}
