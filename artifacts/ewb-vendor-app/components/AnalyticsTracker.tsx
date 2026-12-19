import { useEffect } from 'react';
import { Platform } from 'react-native';
import { useSegments } from 'expo-router';
import type * as RNFirebaseAnalytics from '@react-native-firebase/analytics';
import { useAppSelector } from '@/state/app-store';

type Sdk = typeof RNFirebaseAnalytics;
type Client = { sdk: Sdk; analytics: ReturnType<Sdk['getAnalytics']> };

let client: Client | null | undefined;

/** Android only, loaded with require so web and Expo Go (no native module) keep working. */
function load(): Client | null {
  if (client !== undefined) return client;
  if (Platform.OS !== 'android') return (client = null);
  try {
    const sdk = require('@react-native-firebase/analytics') as Sdk;
    client = { sdk, analytics: sdk.getAnalytics() };
  } catch {
    client = null;
  }
  return client;
}

/**
 * Google Analytics for Firebase on Android: the GA4 property linked to Firebase project ewb---generator,
 * the same one the website reports to. The native SDK records first opens, sessions and app updates
 * by itself. A React Native app is one Android activity, so this adds a screen_view for each route.
 * Screen names come from the route pattern ("/invoice/[id]"), never the real IDs. Users are tagged
 * with the workspace ID only, never e-mail, phone or GSTIN.
 */
export function AnalyticsTracker() {
  const workspaceId = useAppSelector((store) => store.workspaceId);
  const segments = useSegments() as string[];
  const screen = '/' + segments.filter((part) => !part.startsWith('(')).join('/');

  useEffect(() => {
    const c = load();
    if (c) void c.sdk.logScreenView(c.analytics, { screen_name: screen, screen_class: screen }).catch(() => undefined);
  }, [screen]);

  useEffect(() => {
    const c = load();
    if (c) void c.sdk.setUserId(c.analytics, workspaceId ?? null).catch(() => undefined);
  }, [workspaceId]);

  return null;
}
