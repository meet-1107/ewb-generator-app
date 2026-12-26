import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { useSyncExternalStore } from 'react';
import { api, ApiError, type PaymentStep } from '@/lib/api';
import type { PlanInfo } from '@/lib/plan';
import { finishPlayPurchase, ownedPlayPurchases, type PlayPurchase } from '@/lib/play-billing';

/**
 * Google Play purchases, sent to the server, which checks them with Google and puts the account on the plan.
 * components/PlanManager listens for new ones and looks for unfinished ones; app/subscription starts them.
 */

/** Plans are sold as plan_basic, plan_pro…; anything else is a credit pack from before plans. */
export const isPlanProduct = (productId: string) => productId.startsWith('plan_');

let confirming = false;
const listeners = new Set<() => void>();
function setConfirming(value: boolean) {
  confirming = value;
  listeners.forEach((listener) => listener());
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
/** A payment is being checked with Google Play now. */
export const useConfirmingPayment = () => useSyncExternalStore(subscribe, () => confirming, () => false);

/** The admin panel's payment log; never in the way of a payment. */
export function logPayment(step: PaymentStep, note: string) {
  void api.paymentStep(step, { note: note.slice(0, 200), appVersion: Constants.expoConfig?.version }).catch(() => undefined);
}

export type Claim =
  | { kind: 'plan'; plan: PlanInfo }
  | { kind: 'credits'; credits: number }
  | { kind: 'pending' }
  /** Nothing new: handled before, or being sent right now. */
  | { kind: 'done' }
  | { kind: 'problem'; message: string };

const claimedKey = (account: string) => `ewb-vendor-v1:plan-token:${account}`;
/** Purchases being sent, so one is not sent twice at once (the listener and the check at start). */
const inFlight = new Set<string>();

/** Sends one purchase to the server. Safe to repeat. */
export async function claimPurchase(purchase: PlayPurchase, account: string): Promise<Claim> {
  if (purchase.purchaseState === 'pending') return { kind: 'pending' };
  const token = purchase.purchaseToken;
  if (purchase.purchaseState !== 'purchased' || !token || inFlight.has(token)) return { kind: 'done' };
  inFlight.add(token);
  setConfirming(true);
  try {
    if (isPlanProduct(purchase.productId)) {
      const answer = await api.claimPlayPlan(token);
      if ('pending' in answer) return { kind: 'pending' };
      await AsyncStorage.setItem(claimedKey(account), token).catch(() => undefined);
      logPayment('returned_paid', `Google Play ${purchase.productId}`);
      return { kind: 'plan', plan: answer };
    }
    const result = await api.verifyPlayPurchase(purchase.productId, token);
    if (result.pending) return { kind: 'pending' };
    await finishPlayPurchase(purchase);
    return result.credited ? { kind: 'credits', credits: result.purchase?.credits ?? 0 } : { kind: 'done' };
  } catch (error) {
    const message = error instanceof ApiError ? error.message : 'Could not confirm the payment.';
    logPayment('payment_error', `Google Play ${purchase.productId}: ${message}`);
    return { kind: 'problem', message };
  } finally {
    inFlight.delete(token);
    setConfirming(false);
  }
}

/**
 * Looks at what Google Play holds for this phone and sends what the server may not have: a payment finished while the
 * app was closed, a plan bought on another phone. `asked`: the user tapped Restore, so the running plan is sent again too.
 */
export async function claimOwnedPurchases(account: string, current: PlanInfo | null, asked = false): Promise<Claim[]> {
  const claims: Claim[] = [];
  const known = asked ? null : await AsyncStorage.getItem(claimedKey(account)).catch(() => null);
  for (const purchase of await ownedPlayPurchases()) {
    const owner = purchase.obfuscatedAccountIdAndroid;
    if (isPlanProduct(purchase.productId) && owner && owner !== account) {
      if (asked) claims.push({ kind: 'problem', message: 'The plan on this phone was bought for another E-Way Easy account. Sign in to that account to use it.' });
      continue;
    }
    // Sent before, and the plan is running: the server follows its renewals by itself.
    if (known && purchase.purchaseToken === known && current?.state === 'active') continue;
    const claim = await claimPurchase(purchase, account);
    if (claim.kind !== 'done') claims.push(claim);
  }
  return claims;
}
