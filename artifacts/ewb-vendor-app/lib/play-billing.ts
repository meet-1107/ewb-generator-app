import Constants from 'expo-constants';
import { Linking, Platform } from 'react-native';

/** The few parts of expo-iap used here (loaded with require, Android only). */
type Offer = { id?: string | null; displayPrice: string; basePlanIdAndroid?: string | null; offerTokenAndroid?: string | null };
type PlayProduct = { id: string; subscriptionOffers?: Offer[] | null };
export type PlayPurchase = {
  id: string;
  productId: string;
  purchaseToken?: string | null;
  purchaseState: 'pending' | 'purchased' | 'unknown';
  /** The E-Way Easy account it was bought for. */
  obfuscatedAccountIdAndroid?: string | null;
};
export type PlayPurchaseError = { code?: string; message?: string };
type Listener = { remove: () => void };
type SubscriptionRequest = {
  skus: string[];
  subscriptionOffers: { sku: string; offerToken: string }[];
  obfuscatedAccountId: string;
  purchaseToken?: string;
  subscriptionProductReplacementParams?: { oldProductId: string; replacementMode: 'charge-full-price' };
};
type ExpoIap = {
  initConnection: () => Promise<boolean>;
  fetchProducts: (request: { skus: string[]; type: 'subs' }) => Promise<PlayProduct[] | null>;
  requestPurchase: (props: { request: { google: SubscriptionRequest }; type: 'subs' }) => Promise<unknown>;
  getAvailablePurchases: () => Promise<PlayPurchase[]>;
  finishTransaction: (args: { purchase: PlayPurchase; isConsumable?: boolean }) => Promise<unknown>;
  deepLinkToSubscriptions: (options: { skuAndroid?: string; packageNameAndroid?: string }) => Promise<unknown>;
  purchaseUpdatedListener: (listener: (purchase: PlayPurchase) => void) => Listener;
  purchaseErrorListener: (listener: (error: PlayPurchaseError) => void) => Listener;
};

let loaded: ExpoIap | null | undefined;

/** expo-iap, or null on iOS/web or in a build without it. */
function iap(): ExpoIap | null {
  if (loaded !== undefined) return loaded;
  if (Platform.OS !== 'android') return (loaded = null);
  try {
    loaded = require('expo-iap') as ExpoIap;
  } catch {
    loaded = null;
  }
  return loaded;
}

export function playBillingAvailable() {
  return iap() !== null;
}

let connected: Promise<boolean> | null = null;

/** Connects to Google Play once; false when billing is not available on this phone. */
export async function connectPlay(): Promise<boolean> {
  const sdk = iap();
  if (!sdk) return false;
  if (!connected) {
    connected = sdk.initConnection().then((ok) => Boolean(ok)).catch(() => false);
    const ok = await connected;
    if (!ok) connected = null;
    return ok;
  }
  return connected;
}

/** A plan for one period, as Google Play sells it: its price there, and what the purchase needs. */
export type PlayOffer = { displayPrice: string; offerToken: string };

/** What Google Play sells, by product, then by base plan; {} when Play is not reachable. */
export async function fetchPlayPlans(productIds: string[]): Promise<Record<string, Record<string, PlayOffer>>> {
  const sdk = iap();
  if (!sdk || !productIds.length || !(await connectPlay())) return {};
  try {
    const found: Record<string, Record<string, PlayOffer>> = {};
    for (const product of (await sdk.fetchProducts({ skus: productIds, type: 'subs' })) ?? []) {
      const plans: Record<string, PlayOffer> = {};
      for (const offer of product.subscriptionOffers ?? []) {
        const basePlan = offer.basePlanIdAndroid;
        if (!basePlan || !offer.offerTokenAndroid) continue;
        // The base plan itself (no special offer) is the price shown and bought.
        const plain = !offer.id || offer.id === basePlan;
        if (plain || !plans[basePlan]) plans[basePlan] = { displayPrice: offer.displayPrice, offerToken: offer.offerTokenAndroid };
      }
      found[product.id] = plans;
    }
    return found;
  } catch {
    return {};
  }
}

/**
 * Opens Google's purchase sheet for a plan; the result arrives through the listeners. `replaces`: the plan of this
 * account now, which ends as the new one starts. Google charges the new plan's full price and turns what is left of
 * the old one into extra days. Throws a plain message on failure.
 */
export async function buyPlayPlan(plan: { productId: string; offerToken: string; accountId: string; replaces?: { token: string; productId: string } }): Promise<void> {
  const sdk = iap();
  if (!sdk || !(await connectPlay())) throw new Error('Google Play billing is not available on this phone.');
  try {
    await sdk.requestPurchase({
      request: {
        google: {
          skus: [plan.productId],
          subscriptionOffers: [{ sku: plan.productId, offerToken: plan.offerToken }],
          obfuscatedAccountId: plan.accountId,
          ...(plan.replaces ? { purchaseToken: plan.replaces.token, subscriptionProductReplacementParams: { oldProductId: plan.replaces.productId, replacementMode: 'charge-full-price' } } : {}),
        },
      },
      type: 'subs',
    });
  } catch (error) {
    throw playError(error as PlayPurchaseError);
  }
}

/** Google Play's own page of this subscription: cancel it, or change how it is paid. */
export async function openPlaySubscriptions(productId?: string): Promise<void> {
  const sdk = iap();
  const packageName = Constants.expoConfig?.android?.package ?? 'com.ewayeasy.app';
  if (sdk) {
    try {
      await sdk.deepLinkToSubscriptions({ skuAndroid: productId, packageNameAndroid: packageName });
      return;
    } catch {
      // Opened in the browser below.
    }
  }
  await Linking.openURL(`https://play.google.com/store/account/subscriptions?package=${packageName}${productId ? `&sku=${productId}` : ''}`);
}

/** Purchases Google holds for this phone's Google account: running subscriptions, and old credit packs not credited yet. */
export async function ownedPlayPurchases(): Promise<PlayPurchase[]> {
  const sdk = iap();
  if (!sdk || !(await connectPlay())) return [];
  try {
    return await sdk.getAvailablePurchases();
  } catch {
    return [];
  }
}

/** Consumes a credit pack once it is credited, so Google does not list it again. */
export async function finishPlayPurchase(purchase: PlayPurchase): Promise<boolean> {
  const sdk = iap();
  if (!sdk) return false;
  try {
    await sdk.finishTransaction({ purchase, isConsumable: true });
    return true;
  } catch {
    return false;
  }
}

/** Listens for purchase results; returns the unsubscribe function. */
export function listenPlayPurchases(onPurchase: (purchase: PlayPurchase) => void, onError: (error: PlayPurchaseError) => void): () => void {
  const sdk = iap();
  if (!sdk) return () => undefined;
  try {
    const updated = sdk.purchaseUpdatedListener(onPurchase);
    const failed = sdk.purchaseErrorListener(onError);
    return () => {
      try {
        updated.remove();
        failed.remove();
      } catch {
        // Already removed.
      }
    };
  } catch {
    return () => undefined;
  }
}

export function isPlayUserCancel(error: PlayPurchaseError | null | undefined) {
  return error?.code === 'user-cancelled';
}

export function isPlayAlreadyOwned(error: PlayPurchaseError | null | undefined) {
  return error?.code === 'already-owned';
}

function playError(error: PlayPurchaseError): Error & PlayPurchaseError {
  return Object.assign(new Error(error?.message || 'Google Play could not start the payment.'), { code: error?.code });
}
