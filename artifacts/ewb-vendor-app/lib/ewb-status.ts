import type { EwbRecord } from '@/lib/domain';

/** Days a Part-A-only bill may wait for Part-B (vehicle) after generation. */
export const PART_B_WINDOW_DAYS = 15;

/** True when the stored bill is still waiting for Part-B (no vehicle yet). */
export function isPartBPending(ewb: Pick<EwbRecord, 'status'>) {
  return ewb.status === 'part_b_pending';
}

/**
 * Last moment the bill is usable, in ms. Mirrors liveEwbStatus in lib/domain.ts: a Part-A-only bill
 * may get Part-B for 15 days after generation and its validity starts only when Part-B is entered,
 * so its end is max(validUntil, generatedAt + 15 days).
 */
export function effectiveEnd(ewb: Pick<EwbRecord, 'status' | 'validUntil' | 'generatedAt'>): number {
  const valid = Date.parse(ewb.validUntil);
  if (!isPartBPending(ewb)) return valid;
  const window = Date.parse(ewb.generatedAt) + PART_B_WINDOW_DAYS * 86_400_000;
  if (Number.isNaN(valid)) return window;
  if (Number.isNaN(window)) return valid;
  return Math.max(valid, window);
}

/** effectiveEnd as an ISO string, for display helpers that take ISO timestamps. */
export function effectiveEndIso(ewb: Pick<EwbRecord, 'status' | 'validUntil' | 'generatedAt'>): string {
  const end = effectiveEnd(ewb);
  return Number.isNaN(end) ? ewb.validUntil : new Date(end).toISOString();
}
