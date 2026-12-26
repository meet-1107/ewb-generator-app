import React, { useEffect, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Card, Divider, EmptyState, ListRow, Notice, ScreenHeader, SectionTitle, Segmented, Skeleton, StatusPill, TextBlock } from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { useColors } from '@/hooks/useColors';
import { usePlan } from '@/hooks/usePlan';
import { api, ApiError } from '@/lib/api';
import { PERIODS, periodName, planLimit, planLine, planStateNow, planUsed, type PlanCounts, type PlanInfo, type PlanNeed, type PlanOnSale, type PlanPeriod } from '@/lib/plan';
import { claimOwnedPurchases, logPayment, useConfirmingPayment } from '@/lib/plan-purchases';
import { buyPlayPlan, fetchPlayPlans, openPlaySubscriptions, ownedPlayPurchases, playBillingAvailable, type PlayOffer, type PlayPurchaseError } from '@/lib/play-billing';
import { useAppStore } from '@/state/app-store';

const rupees = (paise: number) => `₹${Math.round(paise / 100).toLocaleString('en-IN')}`;

/** What differs between the plans, in the order it is shown. */
const FEATURES: { need: PlanNeed; label: string; monthly?: boolean }[] = [
  { need: 'invoice', label: 'GST invoices' },
  { need: 'party', label: 'Customers and suppliers' },
  { need: 'product', label: 'Products' },
  { need: 'ewb', label: 'E-way bills', monthly: true },
  { need: 'einvoice', label: 'E-invoices', monthly: true },
  { need: 'catalogue', label: 'Products in the catalogue' },
  { need: 'orders', label: 'Customer orders', monthly: true },
  { need: 'stock', label: 'Stock management' },
];
const IN_EVERY_PLAN = ['1 company (GSTIN)', 'Party ledger with PDF statement', 'Sales, purchase, cash and bank reports', 'Mobile app and web app', 'Backup & security', 'Help & support'];

/** The account's subscription plan: what it has, what is used, and the plans on sale (app/wallet sends here too). */
export default function SubscriptionScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const store = useAppStore();
  const dialog = useDialog();
  const { info, counts } = usePlan();
  const confirming = useConfirmingPayment();
  const [period, setPeriod] = useState<PlanPeriod>(info?.period ?? 'month');
  const [offers, setOffers] = useState<Record<string, Record<string, PlayOffer>> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const canBuy = info?.sales === 'play' && playBillingAvailable();

  const load = async () => setFailed(!(await store.refreshPlan()));
  useEffect(() => {
    if (store.workspaceId) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.workspaceId]);
  const products = info?.plans.map((plan) => plan.playProduct).join(',') ?? '';
  useEffect(() => {
    if (!canBuy || !products) return;
    let live = true;
    void fetchPlayPlans(products.split(',')).then((found) => { if (live) setOffers(found); });
    return () => { live = false; };
  }, [canBuy, products]);

  const refresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const stopped = (plan: PlanOnSale) => Boolean(info && info.source === 'play' && !info.renews && info.plan.id === plan.id && info.period === period && planStateNow(info) === 'active');

  const choose = async (plan: PlanOnSale) => {
    if (!info || busy || confirming) return;
    // Cancelled but still running: Google Play turns its renewal back on, on its own page.
    if (stopped(plan)) return void openPlaySubscriptions(plan.playProduct);
    setBusy(plan.id);
    try {
      if (info.sales === 'sandbox') await takeTestPlan(plan);
      else await buy(plan);
    } finally {
      setBusy(null);
    }
  };

  const takeTestPlan = async (plan: PlanOnSale) => {
    const ok = await dialog.confirm({ title: `Take ${plan.name}?`, message: 'Test server: no payment is taken.', confirmLabel: 'Take plan', icon: 'award' });
    if (!ok) return;
    try {
      store.setPlan(await api.testPlan(plan.id, period));
      dialog.toast(`${plan.name} plan is on`, 'success');
    } catch (error) {
      dialog.toast(error instanceof ApiError ? error.message : 'Check your connection and try again.', 'danger');
    }
  };

  const buy = async (plan: PlanOnSale) => {
    if (!info || !store.workspaceId) return;
    const offerIn = (found: typeof offers) => found?.[plan.playProduct]?.[info.playBasePlans[period]];
    let offer = offerIn(offers);
    if (!offer) {
      // Google Play did not answer when the screen opened: ask it once more.
      const found = await fetchPlayPlans(info.plans.map((item) => item.playProduct));
      offer = offerIn(found);
      if (offer) setOffers(found);
    }
    if (!offer) {
      await dialog.alert({ title: 'Google Play did not answer', message: 'This plan could not be opened in Google Play. Check your internet and the Google account in Play Store, then try again.', tone: 'warning' });
      return;
    }
    let replaces: { token: string; productId: string } | undefined;
    if (info.source === 'play' && info.playProduct && planStateNow(info) === 'active') {
      // The running plan must be handed to Google, or both would be charged.
      const running = (await ownedPlayPurchases()).find((purchase) => purchase.productId === info.playProduct && purchase.purchaseToken);
      if (!running && info.renews) {
        await dialog.alert({ title: 'Bought with another Google account', message: `Your ${info.plan.name} plan was bought with another Google account. Choose that account in the Play Store app, then change the plan here.`, tone: 'warning' });
        return;
      }
      if (running) {
        const ok = await dialog.confirm({ title: `Change to ${plan.name}?`, message: `Google Play charges ${offer.displayPrice} now and the new plan starts at once. What is left of your ${info.plan.name} plan is added as extra days.`, confirmLabel: 'Change plan', icon: 'award' });
        if (!ok) return;
        replaces = { token: running.purchaseToken!, productId: running.productId };
      }
    }
    logPayment('checkout_opened', `Google Play ${plan.playProduct} ${info.playBasePlans[period]}`);
    try {
      // The result comes to components/PlanManager.
      await buyPlayPlan({ productId: plan.playProduct, offerToken: offer.offerToken, accountId: store.workspaceId, replaces });
    } catch (error) {
      // Google's own errors (with a code) are told there too.
      if (!(error as PlayPurchaseError).code) await dialog.alert({ title: 'Could not start the payment', message: (error as Error).message, tone: 'danger' });
    }
  };

  const restore = async () => {
    if (!store.workspaceId || busy) return;
    setBusy('restore');
    try {
      const claims = await claimOwnedPurchases(store.workspaceId, info, true);
      const found = claims.find((claim) => claim.kind === 'plan');
      const problem = claims.find((claim) => claim.kind === 'problem');
      if (found) {
        store.setPlan(found.plan);
        dialog.toast(`${found.plan.plan.name} plan is on`, 'success');
      } else if (claims.some((claim) => claim.kind === 'pending')) await dialog.alert({ title: 'Payment pending', message: 'Your plan starts when Google confirms the payment.', tone: 'warning', icon: 'clock' });
      else await dialog.alert({ title: 'No plan found', message: problem?.message ?? 'Google Play has no running plan for the Google account on this phone. If you bought it with another Google account, choose that one in the Play Store app.', tone: 'warning' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader title="Subscription" subtitle="Your plan and what it has" />
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 30 }]} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={colors.primary} colors={[colors.primary]} />}>
        {!info ? failed ? (
          <Card><EmptyState icon="wifi-off" title="Could not load your plan" body="Check your internet and try again." action={<Button title="Try again" icon="refresh-cw" onPress={() => void load()} />} /></Card>
        ) : (
          <>
            <Skeleton height={170} radius={20} />
            <Skeleton height={44} radius={14} />
            <Skeleton height={260} radius={18} />
          </>
        ) : (
          <>
            <CurrentPlan info={info} counts={counts} />
            {info.paymentProblem ? <Notice tone="danger" title="Google Play could not take your payment" body="Correct the payment method in Google Play to keep your plan." action="Open Google Play" onAction={() => void openPlaySubscriptions(info.playProduct ?? undefined)} /> : null}
            {confirming ? <Notice tone="info" title="Confirming your payment with Google Play…" body="Keep the app open for a moment." /> : null}

            <SectionTitle title="Choose a plan" />
            <Segmented options={PERIODS.map(({ value, label }) => ({ value, label }))} value={period} onChange={setPeriod} />
            {info.sales === 'off' ? (
              <Notice tone="info" title="Plans cannot be bought in the app yet" body="Need one now? Send us a message." action="Chat with support" onAction={() => router.push('/support')} />
            ) : info.sales === 'play' && !playBillingAvailable() ? (
              <Notice tone="info" title="Plans are bought in the Android app" body="Open E-Way Easy on your Android phone and choose a plan there. It works here too, on the same account." />
            ) : null}
            {info.plans.map((plan) => {
              const current = info.plan.id === plan.id && planStateNow(info) === 'active';
              return (
                <PlanCard
                  key={plan.id}
                  plan={plan}
                  period={period}
                  playPrice={offers?.[plan.playProduct]?.[info.playBasePlans[period]]?.displayPrice}
                  current={current}
                  // The same plan can be taken for another period.
                  chosen={current && info.period === period && !stopped(plan)}
                  stopped={stopped(plan)}
                  changes={planStateNow(info) === 'active'}
                  buyable={info.sales === 'sandbox' || canBuy}
                  loading={busy === plan.id}
                  disabled={Boolean(busy) || confirming || (canBuy && !offers)}
                  onChoose={() => void choose(plan)}
                />
              );
            })}

            <Card style={{ gap: 10 }}>
              <TextBlock size={15} weight="bold">In every plan</TextBlock>
              {IN_EVERY_PLAN.map((item) => (
                <View key={item} style={styles.feature}>
                  <Feather name="check" size={15} color={colors.successForeground} />
                  <TextBlock size={13} style={{ flex: 1 }}>{item}</TextBlock>
                </View>
              ))}
            </Card>

            <Card style={{ padding: 0, gap: 0 }}>
              {info.source === 'play' ? (
                <>
                  <ListRow icon="external-link" title="Manage in Google Play" detail="Cancel the plan or change how you pay" onPress={() => void openPlaySubscriptions(info.playProduct ?? undefined)} testID="plan-manage" />
                  <Divider inset={64} />
                </>
              ) : null}
              {canBuy ? (
                <>
                  <ListRow icon="refresh-cw" title={busy === 'restore' ? 'Checking Google Play…' : 'Restore a plan'} detail="Bought a plan but it does not show here" onPress={() => void restore()} testID="plan-restore" />
                  <Divider inset={64} />
                </>
              ) : null}
              <ListRow icon="file-text" title="Billing invoices" detail="Invoices and history of your payments" onPress={() => router.push('/billing')} testID="plan-billing" />
            </Card>
            <TextBlock size={12} color={colors.mutedForeground} style={{ textAlign: 'center', lineHeight: 18 }}>
              {info.sales === 'play' ? 'Paid through Google Play. The plan renews by itself until you cancel it in Google Play.' : 'A plan runs from the day you take it.'}
            </TextBlock>
            <TextBlock size={12} color={colors.mutedForeground} style={{ textAlign: 'center', lineHeight: 18 }}>When a plan ends, everything you saved stays: you can still see, print and share it.</TextBlock>
          </>
        )}
      </ScrollView>
    </View>
  );
}

/** The plan now, until when, and how much of its limits is used. */
function CurrentPlan({ info, counts }: { info: PlanInfo; counts: PlanCounts }) {
  const colors = useColors();
  const state = planStateNow(info);
  const trial = info.plan.id === 'trial';
  const meters = FEATURES.filter(({ need }) => need !== 'catalogue' && need !== 'stock').flatMap(({ need, label, monthly }) => {
    const limit = planLimit(info.plan.limits, need);
    return limit ? [{ need, label: monthly && !trial ? `${label} this month` : label, limit, used: planUsed(info, need, counts) }] : [];
  });
  return (
    <LinearGradient colors={[colors.heroStart, colors.heroEnd]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.hero}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
        <View style={{ flex: 1, gap: 2 }}>
          <TextBlock size={11} weight="bold" color={colors.heroMuted} style={{ letterSpacing: 1 }}>YOUR PLAN</TextBlock>
          <TextBlock size={24} weight="bold" color={colors.heroText}>{info.plan.name}</TextBlock>
          <TextBlock size={13} color={state === 'ended' ? colors.warmAccent : colors.heroMuted}>{planLine(info)}</TextBlock>
        </View>
        {info.period && state !== 'ended' ? <StatusPill label={periodName(info.period)} tone="green" /> : null}
      </View>
      {meters.length ? (
        <View style={{ gap: 9, marginTop: 6 }}>
          {meters.map((meter) => {
            const full = meter.used >= meter.limit;
            return (
              <View key={meter.need} style={{ gap: 4 }}>
                <View style={{ flexDirection: 'row', gap: 10 }}>
                  <TextBlock size={12} color={colors.heroMuted} style={{ flex: 1 }}>{meter.label}</TextBlock>
                  <TextBlock size={12} weight="bold" color={full ? colors.warmAccent : colors.heroText}>{`${meter.used} of ${meter.limit}`}</TextBlock>
                </View>
                <View style={styles.track}><View style={{ height: 5, borderRadius: 3, width: `${Math.min(100, (meter.used / meter.limit) * 100)}%`, backgroundColor: full ? colors.warmAccent : '#8fd3ae' }} /></View>
              </View>
            );
          })}
        </View>
      ) : null}
      {info.oldCredits > 0 ? (
        <TextBlock size={12} color={colors.heroMuted} style={{ marginTop: 4, lineHeight: 17 }}>{`You also have ${info.oldCredits.toLocaleString('en-IN')} credits bought earlier. They are used for e-way bills and e-invoices your plan does not cover, 5 for each.`}</TextBlock>
      ) : null}
    </LinearGradient>
  );
}

function PlanCard({ plan, period, playPrice, current, chosen, stopped, changes, buyable, loading, disabled, onChoose }: {
  plan: PlanOnSale;
  period: PlanPeriod;
  /** The price as Google Play says it; the price list until it answers. */
  playPrice?: string;
  current: boolean;
  chosen: boolean;
  /** This plan runs out: its renewal was turned off in Google Play. */
  stopped: boolean;
  /** Another plan is running: this one takes its place. */
  changes: boolean;
  buyable: boolean;
  loading: boolean;
  disabled: boolean;
  onChoose: () => void;
}) {
  const colors = useColors();
  const months = PERIODS.find((item) => item.value === period)!.months;
  const price = plan.prices[period];
  const saved = plan.prices.month * months - price;
  return (
    <Card style={{ gap: 12, ...(current ? { borderColor: colors.primary, borderWidth: 2 } : {}) }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
        <View style={{ flex: 1, gap: 3 }}>
          <TextBlock size={18} weight="bold">{plan.name}</TextBlock>
          {saved > 0 ? <TextBlock size={12} weight="semibold" color={colors.successForeground}>{`Save ${rupees(saved)}`}</TextBlock> : null}
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <TextBlock size={22} weight="bold">{playPrice ?? rupees(price)}</TextBlock>
          <TextBlock size={12} color={colors.mutedForeground}>{`for ${periodName(period)}`}</TextBlock>
        </View>
      </View>
      <Divider />
      <View style={{ gap: 8 }}>
        {FEATURES.map(({ need, label, monthly }) => {
          const limit = planLimit(plan.limits, need);
          const has = limit !== 0;
          // Orders and stock are simply in the plan or not.
          const value = !has ? 'No' : need === 'stock' || (need === 'orders' && limit === null) ? 'Yes' : limit === null ? 'Unlimited' : monthly ? `${limit} a month` : String(limit);
          return (
            <View key={need} style={styles.feature}>
              <Feather name={has ? 'check' : 'x'} size={15} color={has ? colors.successForeground : colors.mutedForeground} />
              <TextBlock size={13} color={has ? undefined : colors.mutedForeground} style={{ flex: 1 }}>{label}</TextBlock>
              <TextBlock size={13} weight="semibold" color={has ? undefined : colors.mutedForeground}>{value}</TextBlock>
            </View>
          );
        })}
      </View>
      {chosen ? (
        <View style={{ alignSelf: 'flex-start' }}><StatusPill label="Your plan now" tone="green" icon="check" /></View>
      ) : buyable ? (
        <Button title={stopped ? 'Turn renewal back on' : changes ? (current ? `Change to ${periodName(period)}` : `Change to ${plan.name}`) : `Take ${plan.name}`} variant={changes ? 'outline' : undefined} loading={loading} disabled={disabled} onPress={onChoose} testID={`plan-choose-${plan.id}`} />
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  body: { padding: 18, gap: 14 },
  hero: { borderRadius: 20, padding: 18, gap: 8 },
  track: { height: 5, borderRadius: 3, backgroundColor: 'rgba(255, 253, 246, 0.16)', overflow: 'hidden' },
  feature: { flexDirection: 'row', alignItems: 'center', gap: 9 },
});
