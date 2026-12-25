import React, { useEffect, useRef, useState } from 'react';
import * as WebBrowser from 'expo-web-browser';
import Constants from 'expo-constants';
import { router, useNavigation } from 'expo-router';
import { ActivityIndicator, AppState, Linking, Platform, Pressable, RefreshControl, Share, StyleSheet, TextInput, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Card, Chip, ChipRow, Divider, EmptyState, Field, KeyValue, ListRow, Notice, ScreenHeader, SectionTitle, Sheet, StatCard, TextBlock } from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { UpiPaySheet } from '@/components/UpiPaySheet';
import { useColors } from '@/hooks/useColors';
import { useWelcomeCredits } from '@/hooks/useWelcomeCredits';
import { api, ApiError, SUPPORT_EMAIL, type CreditPurchase, type PaymentStep, type WalletAction, type WalletEntry, type WalletSummary } from '@/lib/api';
import { formatDate } from '@/lib/domain';
import { buyPlayProduct, fetchPlayProducts, finishPlayPurchase, isPlayAlreadyOwned, isPlayUserCancel, listenPlayPurchases, playBillingAvailable, unfinishedPlayPurchases, type PlayProduct, type PlayPurchase, type PlayPurchaseError } from '@/lib/play-billing';
import { useAppStore } from '@/state/app-store';
import { markCreditsConfirmed } from '@/lib/credit-notice';

/** The "Other" choice among the quick-add packs. */
const OTHER = -1;

const COST_ROWS: { action: WalletAction; label: string }[] = [
  { action: 'generate', label: 'Generate a new e-way bill' },
  { action: 'part_b', label: 'Update Part-B (vehicle)' },
  { action: 'consolidate', label: 'Consolidated e-way bill' },
  { action: 'cancel', label: 'Cancel an e-way bill' },
  { action: 'extend', label: 'Extend validity' },
  { action: 'einvoice', label: 'Generate an e-invoice (IRN)' },
  { action: 'einvoice_cancel', label: 'Cancel an e-invoice' },
];

export default function WalletScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const store = useAppStore();
  const dialog = useDialog();
  const [refreshing, setRefreshing] = useState(false);
  const [buying, setBuying] = useState<number | null>(null);
  // Taken before the confirm dialog, so a double tap cannot open two payment links.
  const buyGuard = useRef(false);
  const [custom, setCustom] = useState('');
  const wallet = store.wallet;
  const welcomeCredits = useWelcomeCredits();
  const pricing = wallet?.pricing;
  const rupees = (credits: number) => `₹${((credits * (pricing?.creditPricePaise ?? 100)) / 100).toLocaleString('en-IN')}`;
  /** Pack chosen on the balance card; the middle pack until the user picks one. */
  const [pick, setPick] = useState<number | null>(null);
  const packs = pricing?.packs ?? [];
  /** "Other": the user types any number of credits (150, 200…). */
  const other = pick === OTHER;
  const quickPack = other ? Number(custom) || 0 : pick && packs.includes(pick) ? pick : packs[Math.floor((packs.length - 1) / 2)] ?? 0;

  useEffect(() => {
    void store.refreshWallet();
    logStep('wallet_opened');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refresh = async () => {
    setRefreshing(true);
    await store.refreshWallet();
    setRefreshing(false);
  };

  /** Credits shown on the secure checkout sheet before paying; null when it is closed. */
  const [checkout, setCheckout] = useState<number | null>(null);
  /** A payment being confirmed with Razorpay after the user came back from it. */
  const [confirming, setConfirming] = useState<CreditPurchase | null>(null);
  /** Pay by UPI to the owner's UPI ID (QR + UTR); null when not offered. */
  const upi = pricing?.upi ?? null;
  /** Credits shown on the UPI sheet; null when it is closed. */
  const [upiPack, setUpiPack] = useState<number | null>(null);
  /** Buying works online (Razorpay/test) or by UPI. */
  const canBuy = Boolean(pricing && (pricing.payments !== 'off' || upi));

  /** Reports a step buying credits to the admin panel's payment log; never blocks or fails the purchase. */
  const logStep = (step: PaymentStep, details: { credits?: number; purchaseId?: string; note?: string } = {}) => {
    void api.paymentStep(step, { ...details, appVersion: Constants.expoConfig?.version }).catch(() => undefined);
  };

  /** Credit packs sold through Google Play (Android); null keeps Razorpay / UPI / Request credits. */
  const play = pricing?.playBilling ?? null;
  const playStore = usePlayBilling(play, logStep);

  const navigation = useNavigation();
  /** Paid: straight to Home, which shows the new balance and what was added. */
  const paid = (credits: number, balance: number | undefined) => {
    store.setWalletBalance(balance);
    void store.refreshWallet();
    // The user went on to another screen while the payment was confirmed: they stay there.
    if (!navigation.isFocused()) {
      dialog.toast(`${credits} credits added`, 'success');
      return;
    }
    markCreditsConfirmed(credits);
    router.dismissTo({ pathname: '/(tabs)', params: { credited: String(credits) } });
  };

  /** Waits for Razorpay to report the payment (the webhook may also credit it first). */
  const confirmPaid = async (purchase: CreditPurchase) => {
    setConfirming(purchase);
    try {
      for (let attempt = 0; attempt < 6; attempt++) {
        const { purchase: latest, balance } = await api.purchaseStatus(purchase.id);
        if (latest.status === 'paid') {
          logStep('returned_paid', { credits: latest.credits, purchaseId: latest.id });
          return paid(latest.credits, balance);
        }
        if (latest.status !== 'created') break;
        await new Promise((resolve) => setTimeout(resolve, 2500));
      }
      logStep('returned_unpaid', { credits: purchase.credits, purchaseId: purchase.id });
      dialog.toast('Payment not confirmed yet. Credits are added automatically once it is.', 'default');
    } catch (error) {
      logStep('payment_error', { purchaseId: purchase.id, note: `Status check failed: ${(error as Error)?.message ?? ''}`.slice(0, 200) });
      dialog.toast('Could not check the payment right now. If you paid, credits are added automatically within a few minutes.', 'default');
    } finally {
      setConfirming(null);
      void store.refreshWallet();
    }
  };

  // Android: the payment page opens on top and openBrowserAsync returns at once, so the
  // payment is checked when the user comes back to the app instead.
  const awaitingPayment = useRef<CreditPurchase | null>(null);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      const purchase = awaitingPayment.current;
      if (next !== 'active' || !purchase) return;
      awaitingPayment.current = null;
      void confirmPaid(purchase);
    });
    return () => subscription.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const buy = async (credits: number) => {
    if (!pricing || (pricing.payments === 'off' && !upi)) return requestCredits();
    if (!Number.isInteger(credits) || credits < pricing.min || credits > pricing.max) {
      return dialog.toast(`Choose between ${pricing.min} and ${pricing.max.toLocaleString('en-IN')} credits.`, 'danger');
    }
    // Online payments off: UPI is the way to pay.
    if (pricing.payments === 'off') return setUpiPack(credits);
    setCheckout(credits);
    logStep('checkout_opened', { credits });
  };

  /** UTR accepted: the purchase waits for an admin to confirm the money arrived. */
  const upiSubmitted = (message: string) => {
    setUpiPack(null);
    setCustom('');
    void store.refreshWallet();
    void dialog.alert({ title: 'Payment details received', message, tone: 'success', icon: 'check-circle' });
  };

  /** "Pay securely" on the checkout sheet: opens Razorpay, then confirms the payment. */
  const pay = async (credits: number) => {
    if (buyGuard.current) return;
    buyGuard.current = true;
    setCheckout(null);
    setBuying(credits);
    try {
      const { purchase, balance } = await api.buyCredits(credits);
      if (purchase.status === 'paid') {
        logStep('returned_paid', { credits, purchaseId: purchase.id, note: 'Paid at once (test workspace)' });
        paid(credits, balance);
        return;
      } else if (purchase.shortUrl) {
        logStep('payment_page_opened', { credits, purchaseId: purchase.id });
        if (Platform.OS === 'android') awaitingPayment.current = purchase;
        await WebBrowser.openBrowserAsync(purchase.shortUrl).catch(() => Linking.openURL(purchase.shortUrl!));
        if (Platform.OS !== 'android') await confirmPaid(purchase);
      }
      await store.refreshWallet();
      setCustom('');
    } catch (error) {
      logStep('payment_error', { credits, note: (error instanceof ApiError ? error.message : 'Could not start the payment').slice(0, 200) });
      const message = error instanceof ApiError ? error.message : 'Could not start the payment';
      if (upi) {
        buyGuard.current = false;
        setBuying(null);
        const useUpi = await dialog.confirm({ title: 'Could not start the payment', message: `${message}\n\nYou can pay ${rupees(credits)} by UPI instead (scan a QR code or use any UPI app).`, confirmLabel: 'Pay by UPI instead', cancelLabel: 'Not now', icon: 'smartphone' });
        if (useUpi) setUpiPack(credits);
      } else {
        dialog.toast(message, 'danger');
      }
    } finally {
      buyGuard.current = false;
      setBuying(null);
    }
  };

  const requestCredits = async () => {
    const id = store.workspaceId ?? '';
    const body = `Please add credits to my E-Way Easy wallet.\nWallet ID: ${id}\nCredits needed: `;
    if (SUPPORT_EMAIL) {
      await Linking.openURL(`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Add wallet credits')}&body=${encodeURIComponent(body)}`).catch(() => Share.share({ message: body }));
    } else {
      await Share.share({ message: body }).catch(() => undefined);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader title="Wallet" subtitle="Credits for e-way bill actions" />
      <KeyboardAwareScrollViewCompat
        contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 30 }]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
      >
        {playStore.verifying ? (
          <Card style={styles.confirming}>
            <ActivityIndicator color={colors.primary} />
            <View style={{ flex: 1, gap: 2 }}>
              <TextBlock size={14} weight="bold">Confirming your Google Play payment…</TextBlock>
              <TextBlock size={12} color={colors.mutedForeground}>Please keep the app open; this takes a few seconds.</TextBlock>
            </View>
          </Card>
        ) : null}
        {confirming ? (
          <Card style={styles.confirming}>
            <ActivityIndicator color={colors.primary} />
            <View style={{ flex: 1, gap: 2 }}>
              <TextBlock size={14} weight="bold">Confirming your payment…</TextBlock>
              <TextBlock size={12} color={colors.mutedForeground}>{confirming.credits} credits · {rupees(confirming.credits)}. Please keep the app open; this takes a few seconds.</TextBlock>
            </View>
          </Card>
        ) : null}
        {/* The same deep green as the dashboard's wallet strip, with gold for the chosen pack: readable in light and dark. */}
        <LinearGradient colors={[colors.heroStart, colors.heroEnd]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.balance}>
          <View style={styles.balanceDecor} />
          <TextBlock size={11} weight="bold" color={colors.heroMuted} style={{ letterSpacing: 1 }}>AVAILABLE CREDITS</TextBlock>
          <TextBlock size={40} weight="bold" color={colors.heroText}>{wallet ? String(wallet.balance) : '—'}</TextBlock>
          <TextBlock size={12} color={colors.heroMuted}>
            {wallet ? `${wallet.creditsUsed} credits used so far` : store.online === false ? 'Offline — connect to see your balance' : 'Loading…'}
          </TextBlock>
          {play ? (
            <PlayPacks play={play} store={playStore} compact />
          ) : pricing && canBuy && pricing.packs.length ? (
            <View style={styles.quickAdd}>
              <View style={styles.quickPacks} accessibilityRole="radiogroup">
                {pricing.packs.map((credits) => {
                  const selected = credits === quickPack;
                  return (
                    <Pressable
                      key={credits}
                      onPress={() => setPick(credits)}
                      accessibilityRole="radio"
                      accessibilityState={{ selected }}
                      accessibilityLabel={`${credits} credits for ${rupees(credits)}`}
                      style={[styles.quickPack, { borderColor: selected ? colors.warmAccent : HERO_LINE, backgroundColor: selected ? colors.warmAccent : HERO_FILL }]}
                    >
                      <TextBlock size={13} weight="bold" color={selected ? ON_GOLD : colors.heroText}>{credits.toLocaleString('en-IN')}</TextBlock>
                      <TextBlock size={10} color={selected ? ON_GOLD : colors.heroText}>{rupees(credits)}</TextBlock>
                    </Pressable>
                  );
                })}
                <Pressable
                  onPress={() => setPick(OTHER)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: other }}
                  accessibilityLabel="Other amount"
                  style={[styles.quickPack, { borderColor: other ? colors.warmAccent : HERO_LINE, backgroundColor: other ? colors.warmAccent : HERO_FILL }]}
                  testID="wallet-quick-other"
                >
                  <TextBlock size={13} weight="bold" color={other ? ON_GOLD : colors.heroText}>Other</TextBlock>
                  <TextBlock size={10} color={other ? ON_GOLD : colors.heroText}>any amount</TextBlock>
                </Pressable>
              </View>
              {other ? (
                <TextInput
                  value={custom}
                  onChangeText={(value) => setCustom(value.replace(/\D/g, '').slice(0, 6))}
                  keyboardType="number-pad"
                  placeholder={`Credits, ${pricing.min} or more`}
                  placeholderTextColor="#848e88"
                  autoFocus
                  style={[styles.quickInput, { backgroundColor: '#ffffff', color: '#17231c' }]}
                  accessibilityLabel="Number of credits"
                  testID="wallet-quick-custom"
                />
              ) : null}
              <HeroButton
                title={buying !== null && buying === quickPack ? 'Opening…' : quickPack ? `Add ${quickPack.toLocaleString('en-IN')} credits · ${rupees(quickPack)}` : 'Enter the credits to add'}
                icon="plus"
                onPress={() => void buy(quickPack)}
                disabled={buying !== null || !quickPack}
                loading={buying !== null && buying === quickPack}
                testID="wallet-quick-add"
              />
            </View>
          ) : pricing ? (
            <HeroButton title="Request credits" icon="mail" onPress={() => void requestCredits()} style={{ marginTop: 10 }} />
          ) : null}
        </LinearGradient>

        {welcomeCredits ? (
          <Notice tone="success" title={`Get ${welcomeCredits} free credits`} body="Save your e-way bill portal API login for your GSTIN and we add free credits to try E-Way Easy. Once per GSTIN." action="Add portal login" onAction={() => router.push('/ewb-login')} />
        ) : wallet && wallet.balance < wallet.costs.generate ? (
          <Notice tone="warning" title="Low balance" body={`Generating an e-way bill needs ${wallet.costs.generate} credits. Add credits to keep generating.`} />
        ) : null}

        <View style={styles.stats}>
          <View style={styles.stat}><StatCard label="E-way bills generated" value={String(wallet?.counts.generate ?? 0)} icon="file-text" tone="green" /></View>
          <View style={styles.stat}><StatCard label="Part-B updates" value={String(wallet?.counts.part_b ?? 0)} icon="truck" /></View>
          <View style={styles.stat}><StatCard label="Consolidated" value={String(wallet?.counts.consolidate ?? 0)} icon="layers" /></View>
          <View style={styles.stat}><StatCard label="Cancelled" value={String(wallet?.counts.cancel ?? 0)} icon="x-circle" /></View>
        </View>

        <SectionTitle title="What each action costs" />
        <Card>
          {COST_ROWS.filter((row) => !row.action.startsWith('einvoice') || wallet?.costs[row.action] !== undefined).map((row, index) => (
            <React.Fragment key={row.action}>
              {index ? <Divider /> : null}
              <KeyValue label={row.label} value={wallet ? (wallet.costs[row.action] ? `${wallet.costs[row.action]} credits` : 'Free') : '—'} strong />
            </React.Fragment>
          ))}
          {wallet?.gstLookups ? (
            <>
              <Divider />
              <KeyValue
                label={`Verify a new party GSTIN (first ${wallet.gstLookups.free} free · ${Math.max(0, wallet.gstLookups.free - wallet.gstLookups.used)} left)`}
                value={wallet.costs.gst_verify ? `${wallet.costs.gst_verify} credit${wallet.costs.gst_verify === 1 ? '' : 's'}` : 'Free'}
                strong
              />
            </>
          ) : wallet ? (
            <>
              <Divider />
              <KeyValue label="Verify a party GSTIN" value="Free" strong />
            </>
          ) : null}
          <TextBlock size={11} color={colors.mutedForeground}>Credits are taken only when the action succeeds. If the government portal rejects it, they are refunded automatically.</TextBlock>
        </Card>

        <Card style={{ padding: 0, gap: 0 }}>
          <ListRow icon="file-text" title="Billing invoices" detail="Invoices and history of your payments" onPress={() => router.push('/billing')} testID="wallet-billing" />
        </Card>

        <SectionTitle title="Buy credits" />
        {play ? (
          playStore.available ? (
            <>
              <PlayPacks play={play} store={playStore} creditsPerBill={wallet?.costs.generate || 5} />
              <TextBlock size={11} color={colors.mutedForeground}>Paid through Google Play. Credits are added as soon as Google confirms the payment and never expire.</TextBlock>
            </>
          ) : (
            <Card>
              <TextBlock size={13} color={colors.mutedForeground}>Credits are bought through Google Play in the Android app. You can also send a request with your wallet ID.</TextBlock>
              <KeyValue label="Wallet ID" value={store.workspaceId ?? '—'} mono />
              <Button title="Request credits" icon="mail" variant="outline" onPress={() => void requestCredits()} />
            </Card>
          )
        ) : pricing && canBuy ? (
          <>
            <View style={styles.packs}>
              {pricing.packs.map((credits) => (
                <Pressable
                  key={credits}
                  onPress={() => void buy(credits)}
                  disabled={buying !== null}
                  accessibilityRole="button"
                  accessibilityLabel={`Buy ${credits} credits for ${rupees(credits)}`}
                  style={({ pressed }) => [styles.pack, { backgroundColor: colors.card, borderColor: colors.border }, pressed && { opacity: 0.8 }, buying === credits && { borderColor: colors.primary }]}
                >
                  <TextBlock size={22} weight="bold">{credits.toLocaleString('en-IN')}</TextBlock>
                  <TextBlock size={11} color={colors.mutedForeground}>credits</TextBlock>
                  <View style={[styles.packPrice, { backgroundColor: colors.accent }]}><TextBlock size={13} weight="bold" color={colors.accentForeground}>{buying === credits ? 'Opening…' : rupees(credits)}</TextBlock></View>
                  <TextBlock size={10} color={colors.mutedForeground}>≈ {Math.floor(credits / (wallet?.costs.generate || 5))} e-way bills</TextBlock>
                </Pressable>
              ))}
            </View>
            <Card>
              <Field label="Other amount (credits)" value={custom} onChangeText={(value) => setCustom(value.replace(/\D/g, '').slice(0, 6))} keyboardType="number-pad" placeholder={`${pricing.min} or more`} hint={custom ? `You pay ${rupees(Number(custom))}` : `1 credit = ${rupees(1)}`} />
              <Button title={custom ? `Buy ${custom} credits` : 'Buy'} icon="credit-card" onPress={() => void buy(Number(custom))} disabled={!custom || buying !== null} loading={buying === Number(custom)} />
              {pricing.payments === 'off' ? <TextBlock size={11} color={colors.mutedForeground}>Pay by UPI (scan a QR code or use any UPI app). Credits are added as soon as we confirm the payment and never expire.</TextBlock> : pricing.payments === 'sandbox' ? <TextBlock size={11} color={colors.mutedForeground}>Test workspace: purchases are instant and free.</TextBlock> : <TextBlock size={11} color={colors.mutedForeground}>Secure payment by Razorpay. Credits are added as soon as the payment succeeds and never expire.</TextBlock>}
            </Card>
          </>
        ) : (
          <Card>
            <TextBlock size={13} color={colors.mutedForeground}>Online payment is not switched on yet. Send a request with your wallet ID and credits will be added after payment.</TextBlock>
            <KeyValue label="Wallet ID" value={store.workspaceId ?? '—'} mono />
            <Button title="Request credits" icon="mail" variant="outline" onPress={() => void requestCredits()} />
          </Card>
        )}

        {upi ? <UpiPayments wallet={wallet} rupees={rupees} /> : null}

        <WalletHistory wallet={wallet} />
      </KeyboardAwareScrollViewCompat>

      {upi && pricing ? (
        <UpiPaySheet
          visible={upiPack !== null}
          credits={upiPack ?? 0}
          creditPricePaise={pricing.creditPricePaise}
          payee={upi}
          onClose={() => setUpiPack(null)}
          onSubmitted={upiSubmitted}
        />
      ) : null}

      <Sheet
        visible={checkout !== null}
        onClose={() => {
          // Closed without tapping Pay: the user went back at checkout.
          if (checkout !== null) logStep('checkout_closed', { credits: checkout });
          setCheckout(null);
        }}
        title="Secure checkout"
        subtitle="Check your order before paying"
        footer={checkout !== null ? (
          <View style={{ gap: 8 }}>
            <Button title={`Pay ${rupees(checkout)} securely`} icon="lock" onPress={() => void pay(checkout)} testID="wallet-pay" />
            <TextBlock size={11} color={colors.mutedForeground} style={{ textAlign: 'center' }}>
              {pricing?.payments === 'sandbox' ? 'Test workspace: no real payment is taken.' : 'You finish the payment on Razorpay’s secure page (razorpay.com).'}
            </TextBlock>
          </View>
        ) : undefined}
      >
        {checkout !== null ? (
          <View style={{ paddingHorizontal: 18, gap: 14 }}>
            <View style={[styles.amount, { backgroundColor: colors.muted }]}>
              <TextBlock size={12} weight="semibold" color={colors.mutedForeground}>YOU PAY</TextBlock>
              <TextBlock size={32} weight="bold">{rupees(checkout)}</TextBlock>
              <TextBlock size={13} color={colors.mutedForeground}>for {checkout.toLocaleString('en-IN')} credits</TextBlock>
            </View>
            <Card style={{ gap: 8 }}>
              <KeyValue label="Credits" value={checkout.toLocaleString('en-IN')} />
              <Divider />
              <KeyValue label="Price per credit" value={rupees(1)} />
              <Divider />
              <KeyValue label="Wallet balance after payment" value={wallet ? `${(wallet.balance + checkout).toLocaleString('en-IN')} credits` : '—'} />
              <Divider />
              <KeyValue label="Total payable" value={rupees(checkout)} strong />
            </Card>
            <View style={{ gap: 12 }}>
              {TRUST.map((item) => (
                <View key={item.title} style={styles.trust}>
                  <View style={[styles.trustIcon, { backgroundColor: colors.successBackground }]}><Feather name={item.icon} size={15} color={colors.successForeground} /></View>
                  <View style={{ flex: 1, gap: 1 }}>
                    <TextBlock size={13} weight="semibold">{item.title}</TextBlock>
                    <TextBlock size={12} color={colors.mutedForeground}>{item.body}</TextBlock>
                  </View>
                </View>
              ))}
            </View>
          </View>
        ) : null}
      </Sheet>
    </View>
  );
}

type PlayConfig = { products: { id: string; credits: number }[] };
type PlayStore = ReturnType<typeof usePlayBilling>;

/**
 * Google Play Billing: loads the packs' prices from Google, opens Google's purchase sheet, sends
 * each purchase token to the server (which checks it with Google and credits it once), then
 * consumes it so the pack can be bought again. When the wallet opens, purchases Google still holds
 * (paid, but not credited because the app or the network stopped half-way) are sent again.
 */
function usePlayBilling(play: PlayConfig | null, logStep: (step: PaymentStep, details?: { credits?: number; purchaseId?: string; note?: string }) => void) {
  const store = useAppStore();
  const dialog = useDialog();
  const available = Boolean(play) && playBillingAvailable();
  const [products, setProducts] = useState<Record<string, PlayProduct>>({});
  const [loaded, setLoaded] = useState(false);
  const [buying, setBuying] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  /** Tokens being sent to the server, so a purchase is not sent twice at once. */
  const inFlight = useRef(new Set<string>());
  const ids = play?.products.map((product) => product.id).join(',') ?? '';
  const creditsOf = (productId: string) => play?.products.find((product) => product.id === productId)?.credits ?? 0;
  const latest = useRef({ creditsOf, logStep, store, dialog });
  latest.current = { creditsOf, logStep, store, dialog };

  /** Sends one purchase to the server. `quiet`: a re-send on wallet open (no alert unless credits were added). */
  const deliver = useRef(async (purchase: PlayPurchase, quiet: boolean) => {
    const { creditsOf: credits, logStep: log, store: app, dialog: ui } = latest.current;
    if (purchase.purchaseState === 'pending') {
      if (!quiet) void ui.alert({ title: 'Payment pending', message: 'Payment pending — credits are added when Google confirms the payment.', tone: 'warning', icon: 'clock' });
      return;
    }
    const token = purchase.purchaseToken;
    if (purchase.purchaseState !== 'purchased' || !token || inFlight.current.has(token)) return;
    inFlight.current.add(token);
    if (!quiet) setVerifying(true);
    try {
      const result = await api.verifyPlayPurchase(purchase.productId, token);
      if (result.pending) {
        if (!quiet) void ui.alert({ title: 'Payment pending', message: 'Payment pending — credits are added when Google confirms the payment.', tone: 'warning', icon: 'clock' });
        return;
      }
      await finishPlayPurchase(purchase);
      app.setWalletBalance(result.balance);
      void app.refreshWallet();
      const added = result.purchase?.credits ?? credits(purchase.productId);
      if (result.credited) {
        log('returned_paid', { credits: added, purchaseId: result.purchase?.id, note: quiet ? 'Google Play (credited on wallet open)' : 'Google Play' });
        void ui.alert({ title: 'Credits added', message: `${added.toLocaleString('en-IN')} credits were added to your wallet${quiet ? ' for an earlier Google Play payment' : ''}. The invoice is in Wallet → Billing invoices.`, tone: 'success', icon: 'check-circle' });
      } else if (!quiet) {
        ui.toast('This payment was already added to your wallet.', 'success');
      }
    } catch (error) {
      const message = error instanceof ApiError ? error.message : 'Could not confirm the payment.';
      log('payment_error', { credits: credits(purchase.productId), note: `Google Play: ${message}`.slice(0, 200) });
      // Not consumed: it is sent again the next time the wallet opens.
      if (!quiet) void ui.alert({ title: 'Payment not confirmed yet', message: `${message}\n\nIf you were charged, the credits are added automatically the next time you open the wallet.`, tone: 'danger' });
    } finally {
      inFlight.current.delete(token);
      if (!quiet) setVerifying(false);
    }
  }).current;

  const recover = useRef(async () => {
    const pending = await unfinishedPlayPurchases();
    for (const purchase of pending) await deliver(purchase, true);
  }).current;

  useEffect(() => {
    if (!available || !ids) return;
    let active = true;
    const stop = listenPlayPurchases(
      (purchase) => {
        setBuying(null);
        void deliver(purchase, false);
      },
      (error: PlayPurchaseError) => {
        setBuying(null);
        if (isPlayUserCancel(error)) return;
        if (isPlayAlreadyOwned(error)) {
          // An earlier payment for this pack was never consumed: credit it now.
          void recover();
          return;
        }
        latest.current.logStep('payment_error', { note: `Google Play: ${error.message ?? error.code ?? ''}`.slice(0, 200) });
        void latest.current.dialog.alert({ title: 'Payment not completed', message: error.message || 'Google Play could not complete the payment.', tone: 'danger' });
      },
    );
    void fetchPlayProducts(ids.split(',')).then((list) => {
      if (!active) return;
      setProducts(Object.fromEntries(list.map((product) => [product.id, product])));
      setLoaded(true);
    });
    void recover();
    return () => {
      active = false;
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [available, ids]);

  const buy = async (productId: string) => {
    if (buying || verifying) return;
    setBuying(productId);
    logStep('checkout_opened', { credits: creditsOf(productId), note: 'Google Play' });
    try {
      await buyPlayProduct(productId);
    } catch (error) {
      setBuying(null);
      if (isPlayUserCancel(error as PlayPurchaseError)) return;
      if (isPlayAlreadyOwned(error as PlayPurchaseError)) return void recover();
      logStep('payment_error', { credits: creditsOf(productId), note: `Google Play: ${(error as Error).message}`.slice(0, 200) });
      void dialog.alert({ title: 'Could not start the payment', message: (error as Error).message, tone: 'danger' });
    }
    // The sheet's result arrives through the listener; requestPurchase may return before it.
    setTimeout(() => setBuying((current) => (current === productId ? null : current)), 1500);
  };

  return { available, products, loaded, buying, verifying, buy };
}

/** The Google Play packs, priced by Google in the user's currency. `compact`: the quick picks on the balance card. */
function PlayPacks({ play, store, compact = false, creditsPerBill = 5 }: { play: PlayConfig; store: PlayStore; compact?: boolean; creditsPerBill?: number }) {
  const colors = useColors();
  const [pick, setPick] = useState<string | null>(null);
  if (!store.available || !play.products.length) return null;
  const busy = store.buying !== null || store.verifying;
  const price = (id: string) => store.products[id]?.displayPrice ?? (store.loaded ? 'Not available' : '…');
  const sellable = (id: string) => Boolean(store.products[id]);

  if (compact) {
    const chosen = play.products.find((product) => product.id === pick) ?? play.products[Math.floor((play.products.length - 1) / 2)]!;
    return (
      <View style={styles.quickAdd}>
        <View style={styles.quickPacks} accessibilityRole="radiogroup">
          {play.products.map((product) => {
            const selected = product.id === chosen.id;
            return (
              <Pressable
                key={product.id}
                onPress={() => setPick(product.id)}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                accessibilityLabel={`${product.credits} credits for ${price(product.id)}`}
                style={[styles.quickPack, { borderColor: selected ? colors.warmAccent : HERO_LINE, backgroundColor: selected ? colors.warmAccent : HERO_FILL }]}
              >
                <TextBlock size={13} weight="bold" color={selected ? ON_GOLD : colors.heroText}>{product.credits.toLocaleString('en-IN')}</TextBlock>
                <TextBlock size={10} color={selected ? ON_GOLD : colors.heroText}>{price(product.id)}</TextBlock>
              </Pressable>
            );
          })}
        </View>
        <HeroButton
          title={store.buying === chosen.id ? 'Opening…' : `Add ${chosen.credits.toLocaleString('en-IN')} credits${sellable(chosen.id) ? ` · ${price(chosen.id)}` : ''}`}
          icon="plus"
          onPress={() => void store.buy(chosen.id)}
          disabled={busy || !sellable(chosen.id)}
          loading={store.buying === chosen.id}
          testID="wallet-quick-add"
        />
      </View>
    );
  }

  return (
    <View style={styles.packs}>
      {play.products.map((product) => (
        <Pressable
          key={product.id}
          onPress={() => void store.buy(product.id)}
          disabled={busy || !sellable(product.id)}
          accessibilityRole="button"
          accessibilityLabel={`Buy ${product.credits} credits for ${price(product.id)}`}
          style={({ pressed }) => [styles.pack, { backgroundColor: colors.card, borderColor: colors.border }, pressed && { opacity: 0.8 }, store.buying === product.id && { borderColor: colors.primary }, !sellable(product.id) && { opacity: 0.6 }]}
        >
          <TextBlock size={22} weight="bold">{product.credits.toLocaleString('en-IN')}</TextBlock>
          <TextBlock size={11} color={colors.mutedForeground}>credits</TextBlock>
          <View style={[styles.packPrice, { backgroundColor: colors.accent }]}><TextBlock size={13} weight="bold" color={colors.accentForeground}>{store.buying === product.id ? 'Opening…' : price(product.id)}</TextBlock></View>
          <TextBlock size={10} color={colors.mutedForeground}>≈ {Math.floor(product.credits / creditsPerBill)} e-way bills</TextBlock>
        </Pressable>
      ))}
    </View>
  );
}

/** Why the payment is safe, shown on the checkout sheet. */
const TRUST: { icon: keyof typeof Feather.glyphMap; title: string; body: string }[] = [
  { icon: 'shield', title: 'Secured by Razorpay', body: 'Pay with UPI, card or net banking on Razorpay’s PCI DSS compliant checkout.' },
  { icon: 'lock', title: 'Your details stay private', body: 'We never see or store your card number, bank login or UPI PIN.' },
  { icon: 'zap', title: 'Credits added instantly', body: 'Credits reach your wallet as soon as the payment succeeds and never expire.' },
  { icon: 'file-text', title: 'Invoice for every payment', body: 'Kept in Wallet → Billing invoices and sent to your email.' },
];

/**
 * UPI payments the user sent a UTR for: waiting for our check (amber), paid, or not
 * confirmed. Reloaded whenever the wallet refreshes; hidden until there is one.
 */
function UpiPayments({ wallet, rupees }: { wallet: WalletSummary | null; rupees: (credits: number) => string }) {
  const colors = useColors();
  const [payments, setPayments] = useState<CreditPurchase[]>([]);

  useEffect(() => {
    if (!wallet) return;
    let active = true;
    api.billingInvoices()
      .then((result) => active && setPayments(result.payments.filter((payment) => payment.provider === 'upi').slice(0, 10)))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [wallet]);

  if (!payments.length) return null;
  return (
    <>
      <SectionTitle title="UPI payments" />
      <Card style={{ padding: 0, gap: 0 }}>
        {payments.map((payment, index) => {
          const utr = payment.utr ?? payment.id.replace(/^upi_/, '');
          const pending = payment.status === 'created';
          const paidOk = payment.status === 'paid';
          const status = pending ? `Verifying UPI payment · UTR ${utr}` : paidOk ? `Paid · UTR ${utr}` : `Not confirmed · UTR ${utr}`;
          return (
            <React.Fragment key={payment.id}>
              {index ? <Divider inset={64} /> : null}
              <ListRow
                icon={pending ? 'clock' : paidOk ? 'check-circle' : 'x-circle'}
                title={`${payment.credits.toLocaleString('en-IN')} credits · ${rupees(payment.credits)}`}
                detail={`${status} · ${formatDate(payment.paidAt ?? payment.createdAt, true)}`}
                right={
                  <TextBlock size={12} weight="bold" color={pending ? colors.warningForeground : paidOk ? colors.successForeground : colors.dangerForeground}>
                    {pending ? 'Verifying' : paidOk ? `+${payment.credits}` : 'Not confirmed'}
                  </TextBlock>
                }
              />
            </React.Fragment>
          );
        })}
      </Card>
      {payments.some((payment) => payment.status === 'created') ? (
        <TextBlock size={11} color={colors.mutedForeground}>Credits are added as soon as we confirm a UPI payment, usually within a few hours. You get a notification and an invoice by email.</TextBlock>
      ) : null}
    </>
  );
}

/** Entries loaded at a time; Show more loads the next page from the server. */
const PAGE = 20;

function monthLabel(month: string) {
  return new Date(`${month}-01T00:00:00+05:30`).toLocaleString('en-IN', { month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
}

/**
 * Latest entries first (all months, or one month), PAGE at a time: Show more
 * loads only the next page, so nothing is fetched that the user does not open.
 */
function WalletHistory({ wallet }: { wallet: WalletSummary | null }) {
  const colors = useColors();
  const months = wallet?.historyMonths ?? [];
  const [month, setMonth] = useState<string | null>(null);
  /** Pages loaded after the first; null while the first page of a month loads. */
  const [entries, setEntries] = useState<WalletEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  // First page: "Recent" comes with the wallet; a month is fetched. Both start
  // over whenever the wallet refreshes (new charges, top-ups).
  useEffect(() => {
    setError('');
    if (!month) {
      setEntries(wallet?.ledger.slice(0, PAGE) ?? []);
      setMore(wallet?.ledgerMore ?? (wallet?.ledger.length ?? 0) > PAGE);
      return;
    }
    let active = true;
    setEntries(null);
    api.walletHistory(month, PAGE)
      .then((result) => {
        if (!active) return;
        setEntries(result.entries);
        setMore(result.more);
      })
      .catch((caught: unknown) => active && setError(caught instanceof ApiError ? caught.message : 'Could not load this month.'));
    return () => {
      active = false;
    };
  }, [month, wallet]);

  const showMore = async () => {
    const last = entries?.[entries.length - 1];
    if (!last || loadingMore) return;
    setLoadingMore(true);
    setError('');
    try {
      const result = await api.walletHistory(month ?? '', PAGE, last.id);
      setEntries((current) => [...(current ?? []), ...result.entries.filter((entry) => !current?.some((item) => item.id === entry.id))]);
      setMore(result.more);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Could not load more entries.');
    } finally {
      setLoadingMore(false);
    }
  };

  const summary = months.find((item) => item.month === month);
  const shown = entries ?? [];

  return (
    <>
      <SectionTitle title="History" />
      {months.length ? (
        <ChipRow>
          <Chip label="Recent" icon="clock" selected={!month} onPress={() => setMonth(null)} />
          {months.map((item) => <Chip key={item.month} label={monthLabel(item.month)} count={item.count} selected={month === item.month} onPress={() => setMonth(item.month)} />)}
        </ChipRow>
      ) : null}
      {summary ? (
        <TextBlock size={12} color={colors.mutedForeground}>{`${summary.count} entries · +${summary.added} added · ${summary.used} used`}</TextBlock>
      ) : null}
      {error ? <Notice title="Check this" body={error} tone="warning" /> : null}
      {month && !entries && !error ? (
        <Card><TextBlock size={13} color={colors.mutedForeground}>Loading {monthLabel(month)}…</TextBlock></Card>
      ) : shown.length ? (
        <Card style={{ padding: 0, gap: 0 }}>
          {shown.map((entry, index) => (
            <React.Fragment key={entry.id}>
              {index ? <Divider inset={64} /> : null}
              <ListRow
                icon={entry.credits > 0 ? 'plus-circle' : entry.status === 'refunded' ? 'rotate-ccw' : 'minus-circle'}
                title={entry.status === 'refunded' ? `${entry.label} — refunded` : entry.label}
                detail={[formatDate(entry.at, true), entry.ewbNumber ? `No. ${entry.ewbNumber}` : null, entry.note].filter(Boolean).join(' · ')}
                right={
                  <TextBlock weight="bold" color={entry.status === 'refunded' ? colors.mutedForeground : entry.credits > 0 ? colors.successForeground : colors.foreground}>
                    {entry.status === 'refunded' ? '0' : `${entry.credits > 0 ? '+' : ''}${entry.credits}`}
                  </TextBlock>
                }
              />
            </React.Fragment>
          ))}
        </Card>
      ) : month ? null : (
        <Card><EmptyState icon="credit-card" title="No activity yet" body="Every e-way bill action and credit top-up appears here." /></Card>
      )}
      {entries && more ? (
        <Button title={loadingMore ? 'Loading…' : 'Show more'} icon="chevrons-down" variant="outline" onPress={() => void showMore()} loading={loadingMore} disabled={loadingMore} testID="wallet-history-more" />
      ) : null}
    </>
  );
}

/** Text and lines on the green balance card; ON_GOLD is the dark text on the gold pick (as on the dashboard). */
const ON_GOLD = '#1b1206';
const HERO_LINE = 'rgba(255, 253, 246, 0.34)';
const HERO_FILL = 'rgba(255, 253, 246, 0.07)';

/** The gold button on the balance card, like the dashboard's Add credits. */
function HeroButton({ title, icon, onPress, disabled, loading, testID, style }: { title: string; icon: React.ComponentProps<typeof Feather>['name']; onPress: () => void; disabled?: boolean; loading?: boolean; testID?: string; style?: object }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled), busy: Boolean(loading) }}
      testID={testID}
      style={({ pressed }) => [styles.heroButton, { backgroundColor: colors.warmAccent, opacity: disabled && !loading ? 0.55 : pressed ? 0.85 : 1 }, style]}
    >
      {loading ? <ActivityIndicator color={ON_GOLD} size="small" /> : <Feather name={icon} size={16} color={ON_GOLD} />}
      <TextBlock size={14} weight="bold" color={ON_GOLD} numberOfLines={1} style={{ flexShrink: 1 }}>{title}</TextBlock>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 14, maxWidth: 720, width: '100%', alignSelf: 'center' },
  balance: { gap: 4, borderRadius: 18, padding: 18, overflow: 'hidden' },
  balanceDecor: { position: 'absolute', right: -50, top: -60, width: 180, height: 180, borderRadius: 90, borderWidth: 26, borderColor: 'rgba(247, 236, 216, 0.06)' },
  heroButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 12, paddingVertical: 12, paddingHorizontal: 14, minHeight: 46 },
  confirming: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  amount: { borderRadius: 16, padding: 16, alignItems: 'center', gap: 2 },
  trust: { flexDirection: 'row', alignItems: 'flex-start', gap: 11 },
  trustIcon: { width: 30, height: 30, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  quickAdd: { gap: 10, marginTop: 10 },
  quickPacks: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  quickInput: { borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10, fontSize: 16, fontWeight: '600' },
  quickPack: { flexGrow: 1, flexBasis: '30%', borderWidth: 1, borderRadius: 12, paddingVertical: 7, alignItems: 'center', gap: 1 },
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  stat: { flexBasis: '47%', flexGrow: 1 },
  packs: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  pack: { flexBasis: '30%', flexGrow: 1, borderWidth: 1, borderRadius: 16, padding: 12, gap: 4, alignItems: 'center' },
  packPrice: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3, marginVertical: 2 },
});
