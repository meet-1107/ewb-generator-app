import { useCallback, useState } from 'react';
import { useDialog } from '@/components/Dialog';
import { api, ApiError, type VerifiedGstin } from '@/lib/api';
import { gstinProblem } from '@/lib/domain';

/**
 * Verifies a GSTIN on the server (one gstinapi.in lookup per GSTIN, then
 * served from the server's saved copy) and returns the registered details.
 * Up to the server's daily limit of new parties and of new transporters (said here
 * when it is reached).
 */
export function useGstinVerify() {
  const dialog = useDialog();
  const [verifying, setVerifying] = useState(false);

  const verify = useCallback(async (raw: string, whose: 'party' | 'transporter' = 'party'): Promise<VerifiedGstin | null> => {
    const gstin = raw.trim().toUpperCase();
    const problem = gstinProblem(gstin);
    if (problem) {
      dialog.toast(problem, 'danger');
      return null;
    }
    setVerifying(true);
    try {
      const { gstin: details, stale } = await api.verifyGstin(gstin, whose);
      if (details.status.toLowerCase() !== 'active') {
        await dialog.alert({ title: `GSTIN is ${details.status}`, message: `${details.legalName} is not active on the GST network${details.cancellationDate ? ` (cancelled ${details.cancellationDate})` : ''}. E-way bills may be rejected.`, tone: 'warning' });
      } else if (stale) {
        // The GST network did not answer: the saved details are filled in, with their age.
        const asOf = new Date(details.statusCheckedAt ?? details.verifiedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
        dialog.toast(`Details filled in. Status last confirmed ${asOf}.`, 'default');
      } else {
        dialog.toast('GSTIN verified — details filled in', 'success');
      }
      return details;
    } catch (error) {
      if (error instanceof ApiError && error.code === 'daily_limit') {
        await dialog.alert({ title: 'Daily limit reached', message: error.message, tone: 'warning' });
        return null;
      }
      dialog.toast(error instanceof ApiError ? error.message : 'Could not verify right now. You can fill the details by hand.', 'danger');
      return null;
    } finally {
      setVerifying(false);
    }
  }, [dialog]);

  return { verify, verifying };
}
