import type { SyncEnvelope } from '@/lib/api';

/** The server takes 2,000 records of a kind and 5 MB in one sync: each request stays well inside that. */
export const BATCH_RECORDS = 1000;
export const BATCH_CHARS = 1_500_000;

/**
 * What to send, in requests the server accepts: normally one, more after restoring a big backup or a long
 * time offline. There is always at least one (it also asks for the changes made elsewhere).
 */
export function syncBatches(collections: Record<string, SyncEnvelope[]>, maxRecords = BATCH_RECORDS, maxChars = BATCH_CHARS): Record<string, SyncEnvelope[]>[] {
  const batches: Record<string, SyncEnvelope[]>[] = [{}];
  let records = 0;
  let chars = 0;
  for (const [name, items] of Object.entries(collections)) {
    for (const item of items) {
      const size = JSON.stringify(item).length;
      if (records && (records >= maxRecords || chars + size > maxChars)) {
        batches.push({});
        records = 0;
        chars = 0;
      }
      (batches[batches.length - 1]![name] ??= []).push(item);
      records += 1;
      chars += size;
    }
  }
  return batches;
}

/**
 * The time to put on a record saved at `at`: later than `after` (the last sync, the record's earlier copy),
 * even when the phone's clock has gone back. Otherwise the record would count as already sent, and never go up.
 */
export function laterThan(at: string, ...after: (string | null | undefined)[]) {
  const last = after.reduce<string>((max, value) => (value && !Number.isNaN(Date.parse(value)) && value > max ? value : max), '');
  return last && at <= last ? new Date(Date.parse(last) + 1).toISOString() : at;
}
