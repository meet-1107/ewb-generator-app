import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Platform, StyleSheet, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { TextBlock } from '@/components/AppUI';
import { useColors } from '@/hooks/useColors';

/** `reading`: the file; `saving`: into the account; `done`: there; `waiting`: on the phone, no internet yet. */
export type FlowStage = 'reading' | 'saving' | 'done' | 'waiting';
type IconName = React.ComponentProps<typeof Feather>['name'];

const NATIVE = Platform.OS !== 'web';
const NODE = 50;
const DOTS = 3;

/**
 * Products on their way: from the file to this phone, and from the phone to the account (which the web app shows too).
 * `done` of `total` are through the present part; `names`: the latest ones.
 */
export function ImportFlow({ stage, title, detail, done, total, names }: { stage: FlowStage; title: string; detail?: string; done: number; total: number; names: string[] }) {
  const colors = useColors();
  const still = useReducedMotion();
  const arrived = stage === 'done';
  const share = total > 0 ? Math.min(1, done / total) : 0;
  const bar = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(bar, { toValue: share, duration: still ? 0 : stage === 'reading' ? 90 : 450, easing: Easing.out(Easing.quad), useNativeDriver: false }).start();
  }, [bar, share, still, stage]);
  return (
    <LinearGradient colors={[colors.heroStart, colors.heroEnd]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.box}>
      <View style={styles.nodes} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <Node icon="file-text" label="CSV file" state="done" />
        <Leg moving={stage === 'reading' && !still} through={stage !== 'reading'} />
        <Node icon="smartphone" label="This phone" state={stage === 'reading' ? 'busy' : 'done'} />
        <Leg moving={stage === 'saving' && !still} through={arrived} />
        <Node icon={stage === 'waiting' ? 'cloud-off' : 'cloud'} label="Your account" state={arrived ? 'done' : stage === 'saving' ? 'busy' : 'idle'} />
      </View>
      <View style={{ gap: 3 }} accessibilityLiveRegion="polite">
        <TextBlock size={18} weight="bold" color={colors.heroText}>{title}</TextBlock>
        {detail ? <TextBlock size={13} color={colors.heroMuted} style={{ lineHeight: 19 }}>{detail}</TextBlock> : null}
      </View>
      <View style={styles.track} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: total, now: done }}>
        <Animated.View style={[styles.fill, { backgroundColor: colors.goldEnd, width: bar.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) }]} />
      </View>
      {names.length ? <View style={styles.names}>{names.map((name, index) => <Name key={`${done}-${name}-${index}`} name={name} still={still} />)}</View> : null}
    </LinearGradient>
  );
}

function Node({ icon, label, state }: { icon: IconName; label: string; state: 'idle' | 'busy' | 'done' }) {
  const colors = useColors();
  const pulse = useRef(new Animated.Value(1)).current;
  const pop = useRef(new Animated.Value(state === 'done' ? 1 : 0)).current;
  useEffect(() => {
    if (state === 'done') Animated.spring(pop, { toValue: 1, friction: 5, tension: 120, useNativeDriver: NATIVE }).start();
    else pop.setValue(0);
    if (state !== 'busy') {
      pulse.setValue(1);
      return undefined;
    }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1.09, duration: 520, easing: Easing.inOut(Easing.quad), useNativeDriver: NATIVE }),
      Animated.timing(pulse, { toValue: 1, duration: 520, easing: Easing.inOut(Easing.quad), useNativeDriver: NATIVE }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [state, pulse, pop]);
  const on = state !== 'idle';
  return (
    <View style={styles.node}>
      <Animated.View style={[styles.circle, { backgroundColor: on ? colors.goldEnd : 'rgba(255, 253, 246, 0.12)', transform: [{ scale: pulse }] }]}>
        <Feather name={icon} size={21} color={on ? colors.goldText : colors.heroMuted} />
      </Animated.View>
      <Animated.View style={[styles.badge, { backgroundColor: colors.heroText, borderColor: colors.heroEnd, transform: [{ scale: pop }] }]}>
        <Feather name="check" size={11} color="#164e3a" />
      </Animated.View>
      <TextBlock size={11} weight="semibold" color={on ? colors.heroText : colors.heroMuted} style={{ textAlign: 'center' }} numberOfLines={1}>{label}</TextBlock>
    </View>
  );
}

/** The way between two places: dots run along it while products are on it. */
function Leg({ moving, through }: { moving: boolean; through: boolean }) {
  const colors = useColors();
  const [width, setWidth] = useState(0);
  const run = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!moving) return undefined;
    run.setValue(0);
    const loop = Animated.loop(Animated.timing(run, { toValue: 1, duration: 1100, easing: Easing.linear, useNativeDriver: NATIVE }));
    loop.start();
    return () => loop.stop();
  }, [moving, run]);
  return (
    <View style={styles.leg} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <View style={[styles.line, { backgroundColor: through ? colors.goldEnd : 'rgba(255, 253, 246, 0.2)' }]} />
      {moving && width ? Array.from({ length: DOTS }, (_, index) => {
        // Each dot starts a third of the way behind the one before it, and comes round again.
        const start = index / DOTS;
        const range = start === 0 ? [0, 1] : [0, 1 - start, 1 - start + 0.0001, 1];
        const at = (value: number) => value * (width - 8);
        return (
          <Animated.View key={index} style={[styles.dot, { backgroundColor: colors.goldEnd, transform: [{ translateX: run.interpolate({ inputRange: range, outputRange: start === 0 ? [at(0), at(1)] : [at(start), at(1), at(0), at(start)] }) }] }]} />
        );
      }) : null}
    </View>
  );
}

function Name({ name, still }: { name: string; still: boolean }) {
  const colors = useColors();
  const come = useRef(new Animated.Value(still ? 1 : 0)).current;
  useEffect(() => {
    Animated.timing(come, { toValue: 1, duration: 160, useNativeDriver: NATIVE }).start();
  }, [come]);
  return (
    <Animated.View style={[styles.name, { opacity: come, transform: [{ translateY: come.interpolate({ inputRange: [0, 1], outputRange: [7, 0] }) }] }]}>
      <Feather name="check" size={13} color={colors.goldEnd} />
      <TextBlock size={13} weight="medium" color={colors.heroText} numberOfLines={1} style={{ flex: 1 }}>{name}</TextBlock>
    </Animated.View>
  );
}

function useReducedMotion() {
  const [still, setStill] = useState(false);
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => { if (active) setStill(value); }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  return still;
}

const styles = StyleSheet.create({
  box: { borderRadius: 20, padding: 18, gap: 16 },
  nodes: { flexDirection: 'row', alignItems: 'flex-start' },
  node: { width: 78, alignItems: 'center', gap: 7 },
  circle: { width: NODE, height: NODE, borderRadius: NODE / 2, alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', top: -3, right: 9, width: 20, height: 20, borderRadius: 10, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  leg: { flex: 1, height: NODE, justifyContent: 'center' },
  line: { height: 3, borderRadius: 2 },
  dot: { position: 'absolute', left: 0, width: 8, height: 8, borderRadius: 4 },
  track: { height: 8, borderRadius: 4, overflow: 'hidden', backgroundColor: 'rgba(255, 253, 246, 0.16)' },
  fill: { height: 8, borderRadius: 4 },
  // Room for three names, so the box does not jump as they come.
  names: { gap: 6, minHeight: 66 },
  name: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
