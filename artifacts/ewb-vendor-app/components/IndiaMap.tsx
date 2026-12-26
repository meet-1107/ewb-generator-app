import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import Svg, { Defs, LinearGradient as SvgGradient, Path, Stop } from 'react-native-svg';
import { INDIA_CITIES, INDIA_HEIGHT, INDIA_ISLANDS, INDIA_LAND, INDIA_WIDTH } from '@/lib/india-outline';
import { tr, useLanguage } from '@/lib/i18n';

/** Who works with the app, each at a place on the map. */
const PEOPLE = [
  { who: 'Trader', makes: 'GST invoice', icon: 'shopping-bag', color: '#005837', at: INDIA_CITIES.mumbai },
  { who: 'Transporter', makes: 'E-way bill', icon: 'truck', color: '#c96f00', at: INDIA_CITIES.kolkata },
  { who: 'GST owner', makes: 'E-invoice', icon: 'file-text', color: '#0c1533', at: INDIA_CITIES.delhi },
] as const;

/** The round trip of the goods, a little curved from city to city. */
const STOPS = [INDIA_CITIES.mumbai, INDIA_CITIES.delhi, INDIA_CITIES.kolkata, INDIA_CITIES.chennai, INDIA_CITIES.mumbai];
const LEGS = STOPS.slice(1).map((to, index) => {
  const from = STOPS[index];
  const bend = [(from[0] + to[0]) / 2 + (to[1] - from[1]) * 0.18, (from[1] + to[1]) / 2 - (to[0] - from[0]) * 0.18];
  return { from, bend, to };
});
const ROUTE = LEGS.map(({ from, bend, to }) => `M${from[0]} ${from[1]}Q${bend[0].toFixed(1)} ${bend[1].toFixed(1)} ${to[0]} ${to[1]}`).join('');
const STEPS = 10;
/** Points along the route, and how far along it each one is (0 to 1), so that the truck keeps one speed. */
const TRIP = (() => {
  const points = LEGS.flatMap(({ from, bend, to }, leg) => Array.from({ length: STEPS + (leg === LEGS.length - 1 ? 1 : 0) }, (_, step) => {
    const t = step / STEPS;
    const mix = (axis: 0 | 1) => (1 - t) ** 2 * from[axis] + 2 * t * (1 - t) * bend[axis] + t ** 2 * to[axis];
    return [mix(0), mix(1)] as const;
  }));
  let length = 0;
  const upTo = points.map((point, index) => (length += index ? Math.hypot(point[0] - points[index - 1][0], point[1] - points[index - 1][1]) : 0));
  return { points, along: upTo.map((value) => value / length) };
})();

const PIN = 19;
const TRUCK = 15;
const NEXT_MS = 2600;
/** After a tap the map waits this long before it goes on by itself. */
const REST_MS = 9000;
const native = Platform.OS !== 'web';

/**
 * The map of India for the first screen: a truck goes round between a trader, a transporter and a GST owner, and a
 * small card says what each of them makes with the app. They take turns; a tap picks one. `card`: where the card
 * 's right top corner
 * is on the map (left out: no card). Nothing moves when the phone asks for less motion.
 */
export function IndiaMap({ width, card }: { width: number; card?: { x: number; y: number } }) {
  const language = useLanguage();
  const scale = width / INDIA_WIDTH;
  const [active, setActive] = useState(0);
  const [picked, setPicked] = useState(0);
  const [still, setStill] = useState(false);
  const trip = useRef(new Animated.Value(0)).current;
  const show = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    let live = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((on) => { if (live) setStill(on); }).catch(() => undefined);
    const change = AccessibilityInfo.addEventListener('reduceMotionChanged', setStill);
    return () => { live = false; change.remove(); };
  }, []);

  useEffect(() => {
    if (still) return;
    trip.setValue(0);
    const moving = Animated.loop(Animated.timing(trip, { toValue: 1, duration: 11_000, easing: Easing.linear, useNativeDriver: native }));
    moving.start();
    return () => moving.stop();
  }, [still, trip]);

  // The next one's turn. `picked` counts taps: each one starts the wait anew.
  useEffect(() => {
    if (still) return;
    const timer = setTimeout(() => { setPicked(0); setActive((now) => (now + 1) % PEOPLE.length); }, picked ? REST_MS : NEXT_MS);
    return () => clearTimeout(timer);
  }, [active, picked, still]);

  useEffect(() => {
    if (still) return show.setValue(1);
    show.setValue(0);
    Animated.timing(show, { toValue: 1, duration: 260, easing: Easing.out(Easing.quad), useNativeDriver: native }).start();
  }, [active, show, still]);

  const move = useMemo(() => {
    const axis = (index: 0 | 1) => trip.interpolate({ inputRange: TRIP.along, outputRange: TRIP.points.map((point) => point[index] * scale - TRUCK / 2) });
    return [{ translateX: axis(0) }, { translateY: axis(1) }];
  }, [scale, trip]);

  const pick = (index: number) => { setActive(index); setPicked((count) => count + 1); };
  const person = PEOPLE[active];

  return (
    <View style={{ width, height: INDIA_HEIGHT * scale }}>
      <Svg width={width} height={INDIA_HEIGHT * scale} viewBox={`0 0 ${INDIA_WIDTH} ${INDIA_HEIGHT}`} pointerEvents="none">
        <Defs>
          <SvgGradient id="india" x1="0" y1="0" x2="0.4" y2="1"><Stop offset="0" stopColor="#dcf1e5" /><Stop offset="1" stopColor="#a3d5b9" /></SvgGradient>
        </Defs>
        <Path d={INDIA_LAND + INDIA_ISLANDS} fill="url(#india)" stroke="#4fa57c" strokeWidth={1.3} strokeLinejoin="round" />
        <Path d={ROUTE} fill="none" stroke="#005837" strokeOpacity={0.5} strokeWidth={1.8} strokeDasharray="4 4" strokeLinecap="round" />
      </Svg>
      {still ? null : (
        <Animated.View pointerEvents="none" style={[styles.truck, { transform: move }]}>
          <Feather name="truck" size={8.5} color="#c96f00" />
        </Animated.View>
      )}
      {PEOPLE.map(({ who, makes, icon, color, at }, index) => {
        const on = index === active;
        return (
          <View key={who} style={[styles.pinSpot, { left: at[0] * scale - PIN / 2, top: at[1] * scale - PIN / 2 }]}>
            {on && !still ? <Pulse color={color} /> : null}
            <Pressable
              onPress={() => pick(index)}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              accessibilityLabel={`${tr(who, language)}: ${tr(makes, language)}`}
              testID={`map-${icon}`}
              style={[styles.pin, { backgroundColor: color, transform: [{ scale: on ? 1.15 : 1 }] }]}
            >
              <Feather name={icon} size={9.5} color="#fff" />
            </Pressable>
          </View>
        );
      })}
      {card ? (
        <Animated.View pointerEvents="none" style={[styles.card, { right: width - card.x, top: card.y }, { borderColor: person.color, opacity: show, transform: [{ translateY: show.interpolate({ inputRange: [0, 1], outputRange: [5, 0] }) }] }]}>
          <Text style={[styles.who, { color: person.color }]} numberOfLines={1} maxFontSizeMultiplier={1.1}>{tr(person.who, language)}</Text>
          <Text style={styles.makes} numberOfLines={1} maxFontSizeMultiplier={1.1}>{tr(person.makes, language)}</Text>
        </Animated.View>
      ) : null}
    </View>
  );
}

/** The ring that spreads from the pin whose turn it is. Its own animation: leaving the screen ends it, and nothing else with it. */
function Pulse({ color }: { color: string }) {
  const spread = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const spreading = Animated.loop(Animated.timing(spread, { toValue: 1, duration: 1500, easing: Easing.out(Easing.quad), useNativeDriver: native }));
    spreading.start();
    return () => spreading.stop();
  }, [spread]);
  return <Animated.View pointerEvents="none" style={[styles.pulse, { backgroundColor: color, opacity: spread.interpolate({ inputRange: [0, 1], outputRange: [0.4, 0] }), transform: [{ scale: spread.interpolate({ inputRange: [0, 1], outputRange: [1, 2.1] }) }] }]} />;
}

const styles = StyleSheet.create({
  pinSpot: { position: 'absolute', width: PIN, height: PIN },
  pulse: { ...StyleSheet.absoluteFill, borderRadius: PIN / 2 },
  pin: { width: PIN, height: PIN, borderRadius: PIN / 2, borderWidth: 1.5, borderColor: '#fff', alignItems: 'center', justifyContent: 'center', elevation: 2, shadowColor: '#0c1533', shadowOpacity: 0.25, shadowRadius: 2, shadowOffset: { width: 0, height: 1 } },
  truck: { position: 'absolute', left: 0, top: 0, width: TRUCK, height: TRUCK, borderRadius: TRUCK / 2, backgroundColor: '#fff', borderWidth: 1, borderColor: '#f0b25e', alignItems: 'center', justifyContent: 'center' },
  card: { position: 'absolute', minWidth: 72, borderWidth: 1, borderRadius: 9, backgroundColor: '#fff', paddingHorizontal: 6, paddingVertical: 3.5, alignItems: 'center' },
  who: { fontFamily: 'Inter_700Bold', fontSize: 9.5, lineHeight: 12.5 },
  makes: { fontFamily: 'Inter_500Medium', fontSize: 9, lineHeight: 12, color: '#565b70' },
});
