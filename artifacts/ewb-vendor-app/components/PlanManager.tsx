import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { useDialog } from '@/components/Dialog';
import { claimOwnedPurchases, claimPurchase, logPayment, type Claim } from '@/lib/plan-purchases';
import { isPlayAlreadyOwned, isPlayUserCancel, listenPlayPurchases, playBillingAvailable } from '@/lib/play-billing';
import { useAuth } from '@/state/auth';
import { useAppSelector } from '@/state/app-store';

const CHECK_AGAIN_MS = 10 * 60_000;

/**
 * Signed in on Android: takes the result of every Google Play purchase, wherever it finishes, and looks for payments
 * that did not reach the account (app closed or no internet half-way). Google refunds a plan the server never hears of.
 */
export default function PlanManager() {
  const auth = useAuth();
  const dialog = useDialog();
  const account = useAppSelector((s) => s.workspaceId);
  const plan = useAppSelector((s) => s.plan);
  const setPlan = useAppSelector((s) => s.setPlan);
  const active = Boolean(auth.signedIn && !auth.previewMode && account && plan?.sales === 'play' && playBillingAvailable());
  const latest = useRef({ plan, setPlan, dialog });
  latest.current = { plan, setPlan, dialog };

  useEffect(() => {
    if (!active || !account) return;
    const tell = (claim: Claim, quiet: boolean) => {
      const { dialog: ui, setPlan: apply, plan: before } = latest.current;
      if (claim.kind === 'plan') {
        apply(claim.plan);
        const name = claim.plan.plan.name;
        if (!quiet) void ui.alert({ title: `${name} plan is on`, message: 'Thank you. Your invoice is in Subscription → Billing invoices, and is sent to your email.', tone: 'success' });
        else if (before?.plan.id !== claim.plan.plan.id) ui.toast(`${name} plan is on`, 'success');
      } else if (claim.kind === 'credits') {
        if (claim.credits) ui.toast(`${claim.credits} credits added for an earlier payment`, 'success');
      } else if (!quiet && claim.kind === 'pending') {
        void ui.alert({ title: 'Payment pending', message: 'Your plan starts when Google confirms the payment.', tone: 'warning', icon: 'clock' });
      } else if (!quiet && claim.kind === 'problem') {
        void ui.alert({ title: 'Payment not confirmed yet', message: `${claim.message}\n\nIf you were charged, the plan is added by itself the next time you open the app.`, tone: 'danger' });
      }
    };
    let checkedAt = 0;
    const check = async () => {
      if (Date.now() - checkedAt < CHECK_AGAIN_MS) return;
      checkedAt = Date.now();
      for (const claim of await claimOwnedPurchases(account, latest.current.plan)) tell(claim, true);
    };
    const stop = listenPlayPurchases(
      (purchase) => void claimPurchase(purchase, account).then((claim) => tell(claim, false)),
      (error) => {
        if (isPlayUserCancel(error)) return logPayment('checkout_closed', 'Google Play');
        if (isPlayAlreadyOwned(error)) {
          // Bought before, and this account never heard of it.
          checkedAt = 0;
          return void check();
        }
        logPayment('payment_error', `Google Play: ${error.message ?? error.code ?? ''}`);
        void latest.current.dialog.alert({ title: 'Payment not completed', message: error.message || 'Google Play could not complete the payment.', tone: 'danger' });
      },
    );
    void check();
    const appState = AppState.addEventListener('change', (next) => { if (next === 'active') void check(); });
    return () => {
      stop();
      appState.remove();
    };
  }, [active, account]);

  return null;
}
