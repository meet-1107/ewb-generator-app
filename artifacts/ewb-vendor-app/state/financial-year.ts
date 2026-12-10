import AsyncStorage from '@react-native-async-storage/async-storage';
import { useMemo, useSyncExternalStore } from 'react';
import { financialYear, today } from '@/lib/domain';
import { useAppStore } from '@/state/app-store';

/**
 * The financial year (1 April – 31 March) the books are viewed in, kept on this phone.
 * Nothing is "closed": balances run over all time, so each year's closing is the next
 * year's opening by itself. Only what the screens show (and new documents' dates) follow it.
 */
const KEY = 'ewb-vendor-v1:financial-year';

/** Start year of a financial year: 2026 for FY 2026-27. */
export const fyStartOf = (date: string) => Number(financialYear(date).from.slice(0, 4));
export const fyRange = (start: number) => financialYear(`${start}-04-01`);
const currentStart = () => fyStartOf(today());

// null = the current year, so the books move to the new year by themselves on 1 April.
let picked: number | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

void AsyncStorage.getItem(KEY)
  .then((value) => {
    const start = Number(value);
    if (start > 1900 && start < currentStart()) {
      picked = start;
      emit();
    }
  })
  .catch(() => undefined);

/** Date for a new document or entry outside React: today, or 31 March of a past year being viewed. */
export const selectedDocumentDate = () => (picked === null ? today() : fyRange(picked).to);

export function setFinancialYear(start: number) {
  picked = start >= currentStart() ? null : start;
  emit();
  void (picked === null ? AsyncStorage.removeItem(KEY) : AsyncStorage.setItem(KEY, String(picked))).catch(() => undefined);
}

export function useFinancialYear() {
  const chosen = useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, () => picked);
  const { invoices, entries } = useAppStore();
  const current = currentStart();
  const start = chosen ?? current;
  const earliest = useMemo(() => {
    let first = `${current - 1}-04-01`;
    for (const invoice of invoices) if (/^\d{4}-\d{2}-\d{2}$/.test(invoice.invoiceDate) && invoice.invoiceDate < first) first = invoice.invoiceDate;
    for (const entry of entries) if (/^\d{4}-\d{2}-\d{2}$/.test(entry.date) && entry.date < first) first = entry.date;
    return fyStartOf(first);
  }, [invoices, entries, current]);
  return useMemo(() => {
    const options: number[] = [];
    for (let year = current; year >= Math.min(earliest, start); year -= 1) options.push(year);
    return {
      start,
      range: fyRange(start),
      isCurrent: start === current,
      current,
      options: options.map((year) => ({ start: year, ...fyRange(year) })),
      setStart: setFinancialYear,
      /** Date for a new invoice or bill: today, or 31 March when a past year is open (so it belongs to that year). */
      documentDate: start === current ? today() : fyRange(start).to,
    };
  }, [start, current, earliest]);
}
