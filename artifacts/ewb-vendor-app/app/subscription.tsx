import React, { useEffect, useRef, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Card, Divider, EmptyState, ListRow, Notice, ScreenHeader, SectionTitle, Segmented, Skeleton, TextBlock } from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { useColors } from '@/hooks/useColors';
import { usePlan } from '@/hooks/usePlan';
import { api, ApiError } from '@/lib/api';
import { formatDate } from '@/lib/domain';
import { tr } from '@/lib/i18n';
import { PERIODS, periodName, planCredit, planGlance, planLimit, planStateNow, planUsed, type PlanCounts, type PlanInfo, type PlanNeed, type PlanOnSale, type PlanPeriod } from '@/lib/plan';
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
  const { info, counts, blockOf } = usePlan();
  const confirming = useConfirmingPayment();
  const [picked, setPeriod] = useState<PlanPeriod | null>(null);
  const period = picked ?? info?.period ?? 'month';
  const [offers, setOffers] = useState<Record<string, Record<string, PlayOffer>> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const canBuy = info?.sales === 'play' && playBillingAvailable();
  // A plan that was taken and is running: it leads the list too.
  const own = info && planStateNow(info) === 'active' ? info.plan.id : null;
  const plans = info ? [...info.plans].sort((a, b) => Number(b.id === own) - Number(a.id === own)) : [];

  // "See plans" on the dashboard opens the screen at the plans on sale (once, not after a refresh).
  const { view, need, more } = useLocalSearchParams<{ view?: string; need?: PlanNeed; more?: string }>();
  // Come from a document the plan had no room for (hooks/usePlan): why, and once there is room the way back to it.
  const block = need ? blockOf(need, Number(more) || 1) : null;
  const [waited] = useState(Boolean(block));
  const scroll = useRef<ScrollView>(null);
  const opened = useRef('');
  const showPlans = (event: LayoutChangeEvent) => {
    // Opened on the plans, and again on "Your plan has room now" once one is taken.
    const part = waited && !block ? 'room' : 'plans';
    if (view !== 'plans' || opened.current === part) return;
    opened.current = part;
    const { y } = event.nativeEvent.layout;
    requestAnimationFrame(() => scroll.current?.scrollTo({ y: Math.max(0, y - 14), animated: false }));
  };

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
      const credit = planCredit(info, plan, period);
      if (running) {
        const message = credit?.days
          ? `Google Play charges ${offer.displayPrice} now and the new plan starts at once. What is left of your ${info.plan.name} plan is worth ${rupees(credit.paise)}. It adds about ${credit.days} days, so ${plan.name} runs until about ${formatDate(credit.until)}.`
          : `Google Play charges ${offer.displayPrice} now and the new plan starts at once. What is left of your ${info.plan.name} plan is added as extra days.`;
        const ok = await dialog.confirm({ title: `Change to ${plan.name}?`, message, confirmLabel: 'Change plan', icon: 'award' });
        if (!ok) return;
        replaces = { token: running.purchaseToken!, productId: running.productId };
      } else if (credit) {
        // Only the Google account that paid can carry over what is left.
        const ok = await dialog.confirm({ title: 'Bought with another Google account', message: `Your ${info.plan.name} plan was bought with another Google account, so its days left cannot be added to the new plan. To keep them, choose that account in the Play Store app first.`, confirmLabel: 'Buy anyway', icon: 'alert-triangle' });
        if (!ok) return;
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
      <ScrollView ref={scroll} contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 30 }]} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={colors.goldEnd} colors={[colors.goldEnd]} />}>
        {!info ? failed ? (
          <Card><EmptyState icon="wifi-off" title="Could not load your plan" body="Check your internet and try again." action={<Button title="Try again" icon="refresh-cw" variant="gold" onPress={() => void load()} />} /></Card>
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
            {confirming ? <Notice tone="gold" title="Confirming your payment with Google Play…" body="Keep the app open for a moment." /> : null}

            <View onLayout={showPlans} style={{ gap: 14 }}>
              {block ? <Notice tone="gold" title={block.title} body={`${tr(block.message)} ${tr(need === 'invoice' && !blockOf('document') ? 'What you filled in is kept. You can also go back and save it as a proforma invoice or a delivery challan.' : 'What you filled in is kept: go back to it when you have a plan.')}`} />
                : waited ? <Notice tone="success" title="Your plan has room now" body="What you filled in is waiting for you." action="Go back and save it" onAction={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)'))} /> : null}
              <SectionTitle title={own ? 'All plans' : 'Choose a plan'} />
            </View>
            <Segmented options={PERIODS.map(({ value, label }) => ({ value, label }))} value={period} onChange={setPeriod} />
            {info.sales === 'off' ? (
              <Notice tone="gold" title="Plans cannot be bought in the app yet" body="Need one now? Send us a message." action="Chat with support" onAction={() => router.push('/support')} />
            ) : info.sales === 'play' && !playBillingAvailable() ? (
              <Notice tone="gold" title="Plans are bought in the Android app" body="Open EwayEasy on your Android phone and choose a plan there. It works here too, on the same account." />
            ) : null}
            {plans.map((plan) => {
              const current = plan.id === own;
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
                  changes={Boolean(own)}
                  from={info.plan.name}
                  credit={planCredit(info, plan, period)}
                  buyable={info.sales === 'sandbox' || canBuy}
                  autopay={info.sales === 'play'}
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
                  <Tick />
                  <TextBlock size={13} style={{ flex: 1 }}>{item}</TextBlock>
                </View>
              ))}
            </Card>

            <Card style={{ padding: 0, gap: 0 }}>
              {info.source === 'play' ? (
                <>
                  <ListRow tone="gold" icon="external-link" title="Manage in Google Play" detail="Cancel the plan or change how you pay" onPress={() => void openPlaySubscriptions(info.playProduct ?? undefined)} testID="plan-manage" />
                  <Divider inset={64} />
                </>
              ) : null}
              {canBuy ? (
                <>
                  <ListRow tone="gold" icon="refresh-cw" title={busy === 'restore' ? 'Checking Google Play…' : 'Restore a plan'} detail="Bought a plan but it does not show here" onPress={() => void restore()} testID="plan-restore" />
                  <Divider inset={64} />
                </>
              ) : null}
              <ListRow tone="gold" icon="file-text" title="Billing invoices" detail="Invoices and history of your payments" onPress={() => router.push('/billing')} testID="plan-billing" />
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
  const { state, left, startLabel, endLabel } = planGlance(info);
  const trial = info.plan.id === 'trial';
  const meters = FEATURES.filter(({ need }) => need !== 'catalogue' && need !== 'stock').flatMap(({ need, label, monthly }) => {
    const limit = planLimit(info.plan.limits, need);
    return limit ? [{ need, label: monthly && !trial ? `${label} this month` : label, limit, used: planUsed(info, need, counts) }] : [];
  });
  return (
    <LinearGradient colors={[colors.goldStart, colors.goldEnd]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.hero}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
        <View style={{ flex: 1, gap: 2 }}>
          <TextBlock size={11} weight="bold" color={colors.goldMuted} style={{ letterSpacing: 1 }}>YOUR PLAN</TextBlock>
          <TextBlock size={24} weight="bold" color={colors.goldText}>{info.plan.name}</TextBlock>
          <TextBlock size={14} weight="bold" color={state === 'ended' ? colors.goldDanger : colors.goldText}>{state === 'ended' ? 'Plan ended' : `${left} day${left === 1 ? '' : 's'} left`}</TextBlock>
        </View>
        {info.period && state !== 'ended' ? <GoldPill label={periodName(info.period)} background={colors.goldTile} color={colors.goldText} /> : null}
      </View>
      <View style={styles.dates}>
        <PlanDate label={startLabel} value={formatDate(info.startedAt)} />
        <PlanDate label={endLabel} value={formatDate(info.endsAt)} />
      </View>
      {meters.length ? (
        <View style={{ gap: 9, marginTop: 6 }}>
          {meters.map((meter) => {
            const full = meter.used >= meter.limit;
            return (
              <View key={meter.need} style={{ gap: 4 }}>
                <View style={{ flexDirection: 'row', gap: 10 }}>
                  <TextBlock size={12} weight="medium" color={colors.goldMuted} style={{ flex: 1 }}>{meter.label}</TextBlock>
                  <TextBlock size={12} weight="bold" color={full ? colors.goldDanger : colors.goldText}>{`${meter.used} of ${meter.limit}`}</TextBlock>
                </View>
                <View style={[styles.track, { backgroundColor: colors.goldTrack }]}><View style={{ height: 5, borderRadius: 3, width: `${Math.min(100, (meter.used / meter.limit) * 100)}%`, backgroundColor: full ? colors.goldDanger : colors.goldMuted }} /></View>
              </View>
            );
          })}
        </View>
      ) : null}
      {/* With autopay on the card says nothing about it (the owner's wish): "Renews on" above is enough. */}
      {info.source === 'play' && info.period && !info.renews && state !== 'ended' ? (
        <View style={[styles.credit, { backgroundColor: colors.goldTile, marginTop: 4 }]} testID="plan-autopay">
          <Feather name="alert-circle" size={16} color={colors.goldText} />
          <TextBlock size={12} weight="medium" color={colors.goldText} style={{ flex: 1, lineHeight: 17 }}>{`Autopay is off: the plan ends on ${formatDate(info.endsAt)}.`}</TextBlock>
        </View>
      ) : null}
      {info.oldCredits > 0 ? (
        <TextBlock size={12} color={colors.goldMuted} style={{ marginTop: 4, lineHeight: 17 }}>{`You also have ${info.oldCredits.toLocaleString('en-IN')} credits bought earlier. Until they are used up they make the e-way bills and e-invoices your plan does not cover, 5 credits for each.`}</TextBlock>
      ) : null}
    </LinearGradient>
  );
}

function PlanDate({ label, value }: { label: string; value: string }) {
  const colors = useColors();
  return (
    <View style={{ flex: 1, gap: 1 }}>
      <TextBlock size={12} color={colors.goldMuted}>{label}</TextBlock>
      <TextBlock size={14} weight="semibold" color={colors.goldText}>{value}</TextBlock>
    </View>
  );
}

/** "Your plan now", "Save ₹98": a small coloured label. */
function GoldPill({ label, icon = false, background, color }: { label: string; icon?: boolean; background: string; color: string }) {
  return (
    <View style={[styles.pill, { backgroundColor: background }]}>
      {icon ? <Feather name="check" size={12} color={color} /> : null}
      <TextBlock size={12} weight="bold" color={color}>{label}</TextBlock>
    </View>
  );
}

function Tick() {
  const colors = useColors();
  return <View style={[styles.tick, { backgroundColor: colors.goldEnd }]}><Feather name="check" size={11} color={colors.goldText} /></View>;
}

/** What Google Play takes by itself, and how often: told before the plan is taken. */
const AUTOPAY: Record<PlanPeriod, (price: string) => string> = {
  month: (price) => `Autopay: Google Play takes ${price} every month by itself. Cancel any time.`,
  half: (price) => `Autopay: Google Play takes ${price} every 6 months by itself. Cancel any time.`,
  year: (price) => `Autopay: Google Play takes ${price} every year by itself. Cancel any time.`,
};

function PlanCard({ plan, period, playPrice, current, chosen, stopped, changes, from, credit, buyable, autopay, loading, disabled, onChoose }: {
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
  /** The plan now, and what is left of it for this one. */
  from: string;
  credit: ReturnType<typeof planCredit>;
  buyable: boolean;
  /** Sold through Google Play, which renews it by itself. */
  autopay: boolean;
  loading: boolean;
  disabled: boolean;
  onChoose: () => void;
}) {
  const colors = useColors();
  const months = PERIODS.find((item) => item.value === period)!.months;
  const price = plan.prices[period];
  const saved = plan.prices.month * months - price;
  return (
    <Card style={{ gap: 12, ...(current ? { borderColor: colors.goldLine, borderWidth: 2 } : {}) }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
        <View style={{ flex: 1, gap: 4 }}>
          <TextBlock size={18} weight="bold">{plan.name}</TextBlock>
          {current ? <GoldPill label="Your plan now" icon background={colors.goldEnd} color={colors.goldText} /> : null}
          {saved > 0 ? <GoldPill label={`Save ${rupees(saved)}`} background={colors.saveBackground} color={colors.saveText} /> : null}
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
              {has ? <Tick /> : <View style={styles.tick}><Feather name="x" size={14} color={colors.mutedForeground} /></View>}
              <TextBlock size={13} color={has ? undefined : colors.mutedForeground} style={{ flex: 1 }}>{label}</TextBlock>
              <TextBlock size={13} weight="semibold" color={has ? undefined : colors.mutedForeground}>{value}</TextBlock>
            </View>
          );
        })}
      </View>
      {buyable && credit ? (
        <View style={[styles.credit, { backgroundColor: colors.goldSoft }]}>
          <Feather name="gift" size={18} color={colors.goldSoftText} />
          <View style={{ flex: 1, gap: 1 }}>
            <TextBlock size={14} weight="bold" color={colors.goldSoftText}>{credit.days === null ? 'Your days left are added' : credit.days === 1 ? 'About 1 extra day' : `About ${credit.days} extra days`}</TextBlock>
            <TextBlock size={12} color={colors.goldSoftText} style={{ lineHeight: 17 }}>{credit.left === 1 ? `For the last day of your ${from} plan, worth ${rupees(credit.paise)}` : `For the ${credit.left} days left of your ${from} plan, worth ${rupees(credit.paise)}`}</TextBlock>
          </View>
        </View>
      ) : null}
      {buyable && !chosen ? (
        <Button title={stopped ? 'Turn renewal back on' : changes ? (current ? `Change to ${periodName(period)}` : `Change to ${plan.name}`) : `Take ${plan.name}`} variant="gold" loading={loading} disabled={disabled} onPress={onChoose} testID={`plan-choose-${plan.id}`} />
      ) : null}
      {buyable && autopay && !chosen ? (
        <View style={styles.autopay}>
          <Feather name="repeat" size={14} color={colors.mutedForeground} style={{ marginTop: 2 }} />
          <TextBlock size={12} color={colors.mutedForeground} style={{ flex: 1, lineHeight: 17 }}>{AUTOPAY[period](playPrice ?? rupees(price))}</TextBlock>
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  body: { padding: 18, gap: 14 },
  hero: { borderRadius: 20, padding: 18, gap: 8 },
  dates: { flexDirection: 'row', gap: 12, marginTop: 4 },
  track: { height: 5, borderRadius: 3, overflow: 'hidden' },
  credit: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 14, paddingVertical: 10, paddingHorizontal: 12 },
  autopay: { flexDirection: 'row', gap: 8 },
  feature: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  tick: { width: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  pill: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 999, paddingVertical: 3, paddingHorizontal: 9 },
});
