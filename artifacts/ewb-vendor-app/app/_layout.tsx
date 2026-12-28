import React, { useEffect, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { SupportBubble } from '@/components/SupportBubble';
import { ClarityTracker } from '@/components/ClarityTracker';
import { AnalyticsTracker } from '@/components/AnalyticsTracker';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  useFonts,
} from '@expo-google-fonts/inter';
import { router, Stack, useSegments } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { AuthProvider, useAuth } from '@/state/auth';
import { AppStoreProvider, useAppSelector } from '@/state/app-store';
import { DialogProvider } from '@/components/Dialog';
import ConsentGate from '@/components/ConsentGate';
import MobileGate from '@/components/MobileGate';
import UpdateGate from '@/components/UpdateGate';
import PushManager from '@/components/PushManager';
import PlanManager from '@/components/PlanManager';
import RatePrompt from '@/components/RatePrompt';
import WebsiteBridge from '@/components/WebsiteBridge';
import { EMBEDDED } from '@/lib/embed';
import { loadThemePreference } from '@/state/theme';
import { loadLanguage } from '@/lib/i18n';
import { useColors } from '@/hooks/useColors';

// Prevent the splash screen from auto-hiding before asset loading is complete.
SplashScreen.preventAutoHideAsync();

const queryClient = new QueryClient();

/** Route guard: no business data is reachable before sign-in and business setup. */
// Its own small component reading only what it needs: a save, a sync or a screen change redraws
// this alone, not the whole navigator with every screen in it.
function AuthGuard() {
  const auth = useAuth();
  const isHydrated = useAppSelector((store) => store.isHydrated);
  const hasBusiness = useAppSelector((store) => Boolean(store.business));
  const accountLoaded = useAppSelector((store) => store.accountLoaded);
  const segments = useSegments();
  const first = segments[0] as string | undefined;
  /** The sign-in screen ("/" or "/sign-in"); "/" alone is ambiguous with the Dashboard tab. */
  const onSignIn = first === undefined || first === 'index' || first === 'sign-in';
  useEffect(() => {
    if (auth.isLoading || !isHydrated) return;
    const signedIn = auth.signedIn;
    if (!signedIn && !onSignIn) router.replace('/sign-in');
    // Setup only once the server confirmed there is no business (not while it is loading).
    else if (signedIn && !hasBusiness && accountLoaded && !onSignIn && first !== 'setup') router.replace('/setup');
  }, [auth.isLoading, auth.signedIn, isHydrated, hasBusiness, accountLoaded, first, onSignIn]);
  return null;
}

function RootLayoutNav() {
  const colors = useColors();
  return (
    <>
      <AuthGuard />
      <StatusBar style={colors.isDark ? 'light' : 'dark'} />
      <PushManager />
      <PlanManager />
      <ClarityTracker />
      <AnalyticsTracker />
      <RatePrompt />
      <WebsiteBridge />
      <UpdateGate>
      <ConsentGate>
      <MobileGate>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background }, animation: 'slide_from_right', freezeOnBlur: true }}>
        <Stack.Screen name="index" options={{ animation: 'fade' }} />
        <Stack.Screen name="sign-in" options={{ animation: 'fade' }} />
        <Stack.Screen name="setup" options={{ animation: 'fade' }} />
        <Stack.Screen name="(tabs)" options={{ animation: 'fade' }} />
        <Stack.Screen name="invoice/new" options={{ presentation: 'modal' }} />
        <Stack.Screen name="invoice/import" options={{ presentation: 'modal' }} />
        <Stack.Screen name="invoice/[id]" />
        <Stack.Screen name="sales" />
        <Stack.Screen name="purchases" />
        <Stack.Screen name="purchase/new" options={{ presentation: 'modal' }} />
        <Stack.Screen name="ewb/review/[invoiceId]" />
        <Stack.Screen name="ewb/[id]" />
        <Stack.Screen name="ewb/consolidate" />
        <Stack.Screen name="ewb/bulk" />
        <Stack.Screen name="einvoice/[invoiceId]" />
        <Stack.Screen name="einvoice-guide" />
        <Stack.Screen name="account" />
        <Stack.Screen name="bank-details" />
        <Stack.Screen name="bank-entry" />
        <Stack.Screen name="cash-entry" />
        <Stack.Screen name="expenses" />
        <Stack.Screen name="ledger/index" />
        <Stack.Screen name="ledger/[key]" />
        <Stack.Screen name="signature" />
        <Stack.Screen name="logo" />
        <Stack.Screen name="layout-preview" />
        <Stack.Screen name="product" />
        <Stack.Screen name="import-products" />
        <Stack.Screen name="catalogue" />
        <Stack.Screen name="stock" />
        <Stack.Screen name="my-orders" />
        <Stack.Screen name="order/[id]" />
        <Stack.Screen name="reports" />
        <Stack.Screen name="wallet" />
        <Stack.Screen name="billing" />
        <Stack.Screen name="ewb-login" />
        <Stack.Screen name="ewb-setup" options={{ animation: 'fade' }} />
        <Stack.Screen name="subscription" />
        <Stack.Screen name="saved/[kind]" />
        <Stack.Screen name="help" />
        <Stack.Screen name="backup" />
        <Stack.Screen name="notifications" />
        <Stack.Screen name="support" />
      </Stack>
      {/* The website has its own support chat. */}
      {EMBEDDED ? null : <SupportBubble />}
      </MobileGate>
      </ConsentGate>
      </UpdateGate>
    </>
  );
}

export default function RootLayout() {
  const [themeReady, setThemeReady] = useState(false);
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });

  useEffect(() => {
    void Promise.allSettled([loadThemePreference(), loadLanguage()]).finally(() => setThemeReady(true));
  }, []);

  useEffect(() => {
    if ((fontsLoaded || fontError) && themeReady) {
      SplashScreen.hideAsync();
    }
  }, [fontsLoaded, fontError, themeReady]);

  if ((!fontsLoaded && !fontError) || !themeReady) return null;

  return (
    <SafeAreaProvider>
      <ErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <GestureHandlerRootView style={{ flex: 1 }}>
            <KeyboardProvider>
              <AuthProvider>
                <AppStoreProvider>
                  <DialogProvider>
                    <RootLayoutNav />
                  </DialogProvider>
                </AppStoreProvider>
              </AuthProvider>
            </KeyboardProvider>
          </GestureHandlerRootView>
        </QueryClientProvider>
      </ErrorBoundary>
    </SafeAreaProvider>
  );
}
