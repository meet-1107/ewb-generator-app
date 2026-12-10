import { Platform } from 'react-native';

/** The few parts of expo-iap used here (loaded with require, Android only). */
export type PlayProduct = { id: string; displayPrice: string; title?: string; currency?: string };
export type PlayPurchase = { id: string; productId: string; purchaseToken?: string | null; purchaseState: 'pending' | 'purchased' | 'unknown' };
export type PlayPurchaseError = { code?: string; message?: string };
type Subscription = { remove: () => void };
type ExpoIap = {
  initConnection: () => Promise<boolean>;
  endConnection: () => Promise<boolean>;
  fetchProducts: (request: { skus: string[]; type?: 'in-app' }) => Promise<PlayProduct[] | null>;
  requestPurchase: (props: { request: { google: { skus: string[] } }; type: 'in-app' }) => Promise<unknown>;
  getAvailablePurchases: () => Promise<PlayPurchase[]>;
  finishTransaction: (args: { purchase: PlayPurchase; isConsumable?: boolean }) => Promise<unknown>;
  purchaseUpdatedListener: (listener: (purchase: PlayPurchase) => void) => Subscription;
  purchaseErrorListener: (listener: (error: PlayPurchaseError) => void) => Subscription;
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

/** Products by id with Google's localized price; [] when Play is not reachable. */
export async function fetchPlayProducts(ids: string[]): Promise<PlayProduct[]> {
  const sdk = iap();
  if (!sdk || !ids.length || !(await connectPlay())) return [];
  try {
    return (await sdk.fetchProducts({ skus: ids, type: 'in-app' })) ?? [];
  } catch {
    return [];
  }
}

/** Opens Google's purchase sheet; the result arrives through the listeners. Throws a plain message on failure. */
export async function buyPlayProduct(productId: string): Promise<void> {
  const sdk = iap();
  if (!sdk || !(await connectPlay())) throw new Error('Google Play billing is not available on this phone.');
  try {
    await sdk.requestPurchase({ request: { google: { skus: [productId] } }, type: 'in-app' });
  } catch (error) {
    throw playError(error as PlayPurchaseError);
  }
}

/** Purchases Google still holds (not consumed yet): bought but maybe not credited. */
export async function unfinishedPlayPurchases(): Promise<PlayPurchase[]> {
  const sdk = iap();
  if (!sdk || !(await connectPlay())) return [];
  try {
    return await sdk.getAvailablePurchases();
  } catch {
    return [];
  }
}

/** Consumes a credited purchase so the pack can be bought again. */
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
