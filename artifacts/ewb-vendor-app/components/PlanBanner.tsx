import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Circle } from 'react-native-svg';
import { TextBlock } from '@/components/AppUI';
import { useColors } from '@/hooks/useColors';
import { formatDate } from '@/lib/domain';
import { planGlance, planLine, type PlanInfo } from '@/lib/plan';

const RING = 46;
const STROKE = 5;

/** The subscription on the dashboard: the plan, the days left of it, when it was bought and ends, and the way to all plans. */
export function PlanBanner({ info }: { info: PlanInfo }) {
  const colors = useColors();
  const { state, left, share, startLabel, endLabel } = planGlance(info);
  const strong = state === 'running' ? colors.planRing : colors.goldDanger;
  const note = state === 'ended' ? info.oldCredits > 0 ? `Your ${info.oldCredits.toLocaleString('en-IN')} credits still make e-way bills and e-invoices.` : 'Your data is safe. Choose a plan to go on.' : info.paymentProblem ? 'Google Play could not take your payment' : null;
  return (
    <LinearGradient colors={[colors.planStart, colors.planEnd]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[styles.banner, { borderColor: colors.planBorder }]}>
      <View style={styles.top}>
        <Pressable
          onPress={() => router.push('/subscription')}
          accessibilityRole="button"
          accessibilityLabel={`Subscription: ${info.plan.name}. ${planLine(info)}`}
          testID="dashboard-plan"
          style={({ pressed }) => [styles.plan, pressed && { opacity: 0.8 }]}
        >
          <TimeRing share={share} color={strong} />
          <View style={{ flex: 1 }}>
            <TextBlock size={18} weight="bold" color={colors.planText} style={{ letterSpacing: -0.3 }} fit>{info.plan.name}</TextBlock>
            <TextBlock size={14} weight="bold" color={strong} fit>{state === 'ended' ? 'Plan ended' : `${left} day${left === 1 ? '' : 's'} left`}</TextBlock>
          </View>
        </Pressable>
        <Pressable
          onPress={() => router.push({ pathname: '/subscription', params: { view: 'plans' } })}
          accessibilityRole="button"
          testID="dashboard-see-plans"
          hitSlop={6}
          style={({ pressed }) => [styles.button, { backgroundColor: colors.planButton, opacity: pressed ? 0.85 : 1 }]}
        >
          <TextBlock size={13} weight="bold" color={colors.planButtonText}>See plans</TextBlock>
          <Feather name="chevron-right" size={15} color={colors.planButtonText} />
        </Pressable>
      </View>
      <View style={styles.dates}>
        <PlanDate label={startLabel} value={formatDate(info.startedAt)} />
        <PlanDate label={endLabel} value={formatDate(info.endsAt)} />
      </View>
      {note ? <TextBlock size={12} weight="medium" color={colors.planText} style={{ lineHeight: 17 }}>{note}</TextBlock> : null}
    </LinearGradient>
  );
}

/** The subscription at the top of Account: golden yellow, so it is found at once. */
export function PlanRow({ info }: { info: PlanInfo | null | undefined }) {
  const colors = useColors();
  return (
    <Pressable onPress={() => router.push('/subscription')} accessibilityRole="button" testID="account-subscription" style={({ pressed }) => pressed && { opacity: 0.85 }}>
      <LinearGradient colors={[colors.goldStart, colors.goldEnd]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.row}>
        <View style={[styles.rowIcon, { backgroundColor: colors.goldTile }]}><Feather name="award" size={17} color={colors.goldText} /></View>
        <View style={{ flex: 1, gap: 3 }}>
          <TextBlock size={14} weight="bold" color={colors.goldText}>Subscription</TextBlock>
          <TextBlock size={12} weight="medium" color={colors.goldMuted} numberOfLines={2}>{info ? `${info.plan.name} · ${planLine(info)}` : 'See your plan and what it has'}</TextBlock>
        </View>
        <Feather name="chevron-right" size={17} color={colors.goldText} />
      </LinearGradient>
    </Pressable>
  );
}

function PlanDate({ label, value }: { label: string; value: string }) {
  const colors = useColors();
  return (
    <View style={styles.date}>
      <TextBlock size={11} color={colors.planMuted} numberOfLines={1}>{label}</TextBlock>
      <TextBlock size={11.5} weight="semibold" color={colors.planText} numberOfLines={1}>{value}</TextBlock>
    </View>
  );
}

/** A ring that empties as the plan runs. */
function TimeRing({ share, color }: { share: number; color: string }) {
  const colors = useColors();
  const radius = (RING - STROKE) / 2;
  const around = 2 * Math.PI * radius;
  return (
    <View style={styles.ring}>
      <Svg width={RING} height={RING} style={StyleSheet.absoluteFill}>
        <Circle cx={RING / 2} cy={RING / 2} r={radius} stroke={colors.planTrack} strokeWidth={STROKE} fill="none" />
        {share > 0 ? (
          <Circle cx={RING / 2} cy={RING / 2} r={radius} stroke={color} strokeWidth={STROKE} strokeLinecap="round" fill="none" strokeDasharray={[around * share, around]} transform={`rotate(-90 ${RING / 2} ${RING / 2})`} />
        ) : null}
      </Svg>
      <Feather name="award" size={18} color={color} />
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { borderRadius: 20, borderWidth: 1, paddingHorizontal: 13, paddingVertical: 11, gap: 9 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  plan: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 11 },
  ring: { width: RING, height: RING, alignItems: 'center', justifyContent: 'center' },
  button: { minHeight: 38, borderRadius: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3, paddingLeft: 13, paddingRight: 9 },
  // The second date goes to its own line when both do not fit on one (large text).
  dates: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 8, rowGap: 3 },
  date: { flexDirection: 'row', alignItems: 'baseline', gap: 4 },
  row: { minHeight: 64, borderRadius: 18, paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12 },
  rowIcon: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
});
