import React, { useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Animated, Image, Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View, type TextInputProps } from 'react-native';
import { Feather } from '@expo/vector-icons';
import Svg, { Defs, LinearGradient as SvgGradient, Path, Stop } from 'react-native-svg';
import { TextBlock } from '@/components/AppUI';
import { IndiaMap } from '@/components/IndiaMap';
import { tr, useLanguage } from '@/lib/i18n';

/**
 * The parts of the first screen (app/index.tsx), drawn after the owner's design. Its picture is a light one,
 * so the screen has its own colours and stays light in the dark theme too.
 */
export const AUTH = {
  background: '#fcfcf8',
  surface: '#ffffff',
  green: '#005837',
  greenMid: '#017c50',
  greenPale: '#cae8d7',
  navy: '#0c1533',
  text: '#565b70',
  placeholder: '#7b7e91',
  border: '#c0c0cb',
  tint: '#eef7f1',
  warning: '#a63d17',
  warningTint: '#fff3ea',
} as const;

/** The design is 887 wide; everything in its picture is placed by this. */
const DESIGN_WIDTH = 887;
export const AUTH_MAX_WIDTH = 480;
export const authScale = (screenWidth: number) => Math.min(screenWidth, AUTH_MAX_WIDTH) / DESIGN_WIDTH;

/** The soft green corner behind the status bar. */
export function AuthCorner() {
  const scale = authScale(useWindowDimensions().width);
  return (
    <Svg width={312 * scale} height={166 * scale} viewBox="0 0 312 166" style={styles.corner} pointerEvents="none">
      <Defs>
        <SvgGradient id="corner" x1="0" y1="1" x2="1" y2="0"><Stop offset="0" stopColor="#e6f3e7" /><Stop offset="1" stopColor="#a8dbb9" /></SvgGradient>
      </Defs>
      <Path d="M0 0H312C262 78 190 84 118 98C58 110 22 136 0 166Z" fill="url(#corner)" />
    </Svg>
  );
}

/** The green waves at the foot of the screen. */
export function AuthWaves({ height }: { height: number }) {
  return (
    <Svg width="100%" height={height} viewBox="0 0 887 250" preserveAspectRatio="none" pointerEvents="none">
      <Defs>
        <SvgGradient id="mid" x1="0" y1="0" x2="1" y2="0"><Stop offset="0" stopColor="#018a59" /><Stop offset="1" stopColor="#016b45" /></SvgGradient>
        <SvgGradient id="deep" x1="0" y1="0" x2="1" y2="1"><Stop offset="0" stopColor="#004a2f" /><Stop offset="1" stopColor="#005c3a" /></SvgGradient>
      </Defs>
      <Path d="M560 96C690 92 800 52 887 0V140H560Z" fill={AUTH.greenPale} />
      <Path d="M0 84C110 32 250 26 400 52C530 76 610 104 720 100V180H0Z" fill="url(#mid)" />
      <Path d="M0 178C110 92 270 74 430 90C610 110 740 110 887 46V250H0Z" fill="url(#deep)" />
    </Svg>
  );
}

/** Where the map starts, in the design's own measure, and where the words beside the logo start, on the screen. */
const MAP_LEFT = 628;
const BRAND_TEXT_LEFT = 108;

/** Logo, name, the big word, the truck picture and the map of India above it. `talk`: the map's card says who does what. */
export function AuthHero({ title, subtitle, size, talk = false }: { title: string; subtitle: string; size: number; talk?: boolean }) {
  const language = useLanguage();
  const scale = authScale(useWindowDimensions().width);
  const wordsWidth = MAP_LEFT * scale - BRAND_TEXT_LEFT;
  return (
    <View style={{ minHeight: 474 * scale, justifyContent: 'space-between', gap: 14 }}>
      <Image
        source={require('@/assets/images/welcome-truck.webp')}
        style={{ position: 'absolute', left: 430 * scale - SIDE, top: 106 * scale, width: 457 * scale, height: 459 * scale }}
        resizeMode="stretch"
        accessibilityIgnoresInvertColors
      />
      <View style={{ position: 'absolute', left: MAP_LEFT * scale - SIDE, top: 12 * scale }}>
        <IndiaMap width={256 * scale} card={talk ? { x: 52 * scale, y: 194 * scale } : undefined} />
      </View>
      <View style={styles.brand} pointerEvents="none">
        <Image source={require('@/assets/images/icon.png')} style={styles.logo} accessibilityIgnoresInvertColors />
        <View style={styles.brandRule} />
        {/* Ends before the map: a longer line runs on below instead of over it. */}
        <View style={{ gap: 1, width: wordsWidth }}>
          <Text style={styles.brandName} maxFontSizeMultiplier={1} numberOfLines={1} adjustsFontSizeToFit>EwayEasy</Text>
          <Text style={[styles.brandLine, { fontSize: Math.max(10.5, Math.min(12, wordsWidth / 13.8)) }]} maxFontSizeMultiplier={1.15}>{tr('Complete Business Solution', language)}</Text>
        </View>
      </View>
      <View style={{ gap: 6, paddingBottom: 8 }} pointerEvents="none">
        <View style={{ alignSelf: 'flex-start', maxWidth: '78%' }}>
          <TextBlock size={size} weight="bold" color={AUTH.green} accessibilityRole="header" style={{ lineHeight: size * 1.22, letterSpacing: -0.6 }}>{title}</TextBlock>
          <Svg width="100%" height={10} viewBox="0 0 428 34" preserveAspectRatio="none" pointerEvents="none">
            <Path d="M0 28C130 -4 300 -4 428 16C300 4 140 6 8 32Z" fill={AUTH.greenMid} />
          </Svg>
        </View>
        {/* As wide as the space left of the truck. */}
        <TextBlock size={11.5} weight="medium" color={AUTH.navy} style={{ width: 530 * scale - SIDE, lineHeight: 16.5, letterSpacing: -0.1 }}>{subtitle}</TextBlock>
      </View>
    </View>
  );
}

/** Space left and right of everything on the screen. */
export const SIDE = 24;

/**
 * "I agree to the Terms…": nothing else on the sign-up screen works before it is ticked. `nudge` counts the
 * taps on something that still waits for it: each one shakes the box and says what to do.
 */
export function AgreeBox({ checked, onToggle, nudge, onTerms, onPrivacy }: { checked: boolean; onToggle: () => void; nudge: number; onTerms: () => void; onPrivacy: () => void }) {
  const language = useLanguage();
  const shake = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!nudge) return;
    shake.setValue(0);
    Animated.sequence([1, -1, 0.6, -0.6, 0].map((toValue) => Animated.timing(shake, { toValue, duration: 60, useNativeDriver: true }))).start();
  }, [nudge, shake]);
  const waiting = nudge > 0 && !checked;
  const terms = <Text key="terms" style={styles.link} onPress={onTerms} accessibilityRole="link">{tr('Terms & Conditions', language)}</Text>;
  const privacy = <Text key="privacy" style={styles.link} onPress={onPrivacy} accessibilityRole="link">{tr('Privacy Policy', language)}</Text>;
  return (
    <Animated.View style={{ transform: [{ translateX: shake.interpolate({ inputRange: [-1, 1], outputRange: [-7, 7] }) }] }}>
      <Pressable
        onPress={onToggle}
        accessibilityRole="checkbox"
        accessibilityState={{ checked }}
        accessibilityLabel={tr('I agree to the Terms & Conditions and the Privacy Policy.', language)}
        testID="auth-agree"
        style={[styles.agree, { borderColor: waiting ? AUTH.warning : checked ? AUTH.green : AUTH.border, backgroundColor: waiting ? AUTH.warningTint : checked ? AUTH.tint : AUTH.surface }]}
      >
        <View style={[styles.tick, { borderColor: waiting ? AUTH.warning : AUTH.green, backgroundColor: checked ? AUTH.green : AUTH.surface }]}>
          {checked ? <Feather name="check" size={16} color="#fff" /> : null}
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={styles.agreeText} maxFontSizeMultiplier={1.4}>
            {language === 'hi' ? <>मैं {terms} तथा {privacy} से सहमत हूँ।</> : <>I agree to the {terms} and the {privacy}.</>}
          </Text>
          {waiting ? <TextBlock size={12} weight="semibold" color={AUTH.warning}>Tick this box first to continue.</TextBlock> : null}
        </View>
      </Pressable>
    </Animated.View>
  );
}

/** `locked`: waits for the tick; a tap on it says so (`onLocked`). */
type Lock = { locked?: boolean; onLocked?: () => void };

export function AuthButton({ title, onPress, loading = false, disabled = false, google = false, locked = false, onLocked, testID }: Lock & { title: string; onPress: () => void; loading?: boolean; disabled?: boolean; google?: boolean; testID?: string }) {
  const color = google ? AUTH.navy : '#fff';
  return (
    <Pressable
      onPress={locked ? onLocked : onPress}
      disabled={disabled || loading}
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || locked, busy: loading }}
      testID={testID}
      style={({ pressed }) => [styles.button, google ? styles.google : { backgroundColor: AUTH.green }, { opacity: pressed && !locked ? 0.85 : 1 }]}
    >
      {/* Only the contents fade while it waits: the picture must not show through the button. */}
      <View style={[styles.buttonRow, (locked || disabled) && { opacity: google ? 0.45 : 0.6 }]}>
        {loading ? <ActivityIndicator color={color} /> : (
          <>
            {google ? <GoogleMark /> : null}
            <TextBlock size={google ? 16 : 17} weight="semibold" color={color}>{title}</TextBlock>
          </>
        )}
      </View>
    </Pressable>
  );
}

function GoogleMark() {
  return (
    <Svg width={26} height={26} viewBox="0 0 48 48">
      <Path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <Path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <Path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <Path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </Svg>
  );
}

export function AuthField({ label, icon, locked = false, onLocked, secureTextEntry, placeholder, testID, ...input }: Lock & Omit<TextInputProps, 'style'> & { label: string; icon: 'mail' | 'lock' | 'hash' }) {
  const language = useLanguage();
  const [focused, setFocused] = useState(false);
  const [reveal, setReveal] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <TextBlock size={14} weight="semibold" color={AUTH.navy}>{label}</TextBlock>
      <View style={[styles.field, { borderColor: focused ? AUTH.green : AUTH.border, borderWidth: focused ? 1.5 : 1 }]}>
        <View style={[styles.fieldRow, locked && { opacity: 0.5 }]}>
          <Feather name={icon} size={20} color={AUTH.navy} />
          <TextInput
            {...input}
            editable={!locked}
            secureTextEntry={secureTextEntry && !reveal}
            placeholder={tr(placeholder, language)}
            placeholderTextColor={AUTH.placeholder}
            selectionColor={AUTH.greenMid}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            accessibilityLabel={tr(label, language)}
            maxFontSizeMultiplier={1.4}
            testID={testID}
            style={styles.input}
          />
          {secureTextEntry ? (
            <Pressable onPress={() => setReveal((current) => !current)} hitSlop={10} accessibilityRole="button" accessibilityLabel={reveal ? 'Hide password' : 'Show password'} style={{ padding: 4 }}>
              <Feather name={reveal ? 'eye-off' : 'eye'} size={20} color={AUTH.navy} />
            </Pressable>
          ) : null}
        </View>
        {locked ? <Pressable onPress={onLocked} style={StyleSheet.absoluteFill} accessibilityElementsHidden importantForAccessibility="no" testID={testID ? `${testID}-locked` : undefined} /> : null}
      </View>
    </View>
  );
}

export function AuthNote({ text, tone, action, onAction }: { text: string; tone: 'info' | 'warning' | 'success'; action?: string; onAction?: () => void }) {
  const warning = tone === 'warning';
  return (
    <View style={[styles.note, { backgroundColor: warning ? AUTH.warningTint : AUTH.tint, borderColor: warning ? '#efc3a8' : AUTH.greenPale }]} accessibilityLiveRegion="polite">
      <Feather name={warning ? 'alert-circle' : tone === 'success' ? 'check-circle' : 'info'} size={18} color={warning ? AUTH.warning : AUTH.green} style={{ marginTop: 1 }} />
      <View style={{ flex: 1, gap: 6 }}>
        <TextBlock size={13} weight="medium" color={AUTH.navy} style={{ lineHeight: 19 }}>{text}</TextBlock>
        {action && onAction ? <Pressable onPress={onAction} accessibilityRole="button" hitSlop={8}><TextBlock size={13} weight="bold" color={AUTH.green}>{action}</TextBlock></Pressable> : null}
      </View>
    </View>
  );
}

export function AuthOr() {
  return (
    <View style={styles.or}>
      <View style={styles.rule} />
      <TextBlock size={13} weight="medium" color={AUTH.text}>OR</TextBlock>
      <View style={styles.rule} />
    </View>
  );
}

export function AuthLink({ children, onPress, disabled, size = 14, testID }: { children: ReactNode; onPress: () => void; disabled?: boolean; size?: number; testID?: string }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} hitSlop={10} accessibilityRole="button" testID={testID}>
      <TextBlock size={size} weight="semibold" color={disabled ? AUTH.placeholder : AUTH.green}>{children}</TextBlock>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  corner: { position: 'absolute', top: 0, left: 0 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 13 },
  logo: { width: 57, height: 57, borderRadius: 17 },
  brandRule: { width: 1.5, height: 44, backgroundColor: AUTH.green },
  brandName: { fontFamily: 'Inter_600SemiBold', fontSize: 24, lineHeight: 29, letterSpacing: -0.5, color: AUTH.green },
  brandLine: { fontFamily: 'Inter_500Medium', fontSize: 12, lineHeight: 16, color: AUTH.text },
  agree: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1.5, borderRadius: 16, paddingHorizontal: 13, paddingVertical: 9, minHeight: 54 },
  tick: { width: 26, height: 26, borderWidth: 2, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  agreeText: { fontFamily: 'Inter_500Medium', fontSize: 13, lineHeight: 18, color: AUTH.navy },
  link: { fontFamily: 'Inter_600SemiBold', color: AUTH.green, textDecorationLine: 'underline' },
  button: { minHeight: 50, borderRadius: 17, justifyContent: 'center' },
  buttonRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 16, paddingHorizontal: 16, paddingVertical: 10 },
  google: { backgroundColor: AUTH.surface, borderWidth: 1, borderColor: AUTH.border },
  field: { backgroundColor: AUTH.surface, borderRadius: 15, minHeight: 50, justifyContent: 'center', overflow: 'hidden' },
  fieldRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 15 },
  input: { flex: 1, minWidth: 0, paddingVertical: 12, fontSize: 15, fontFamily: 'Inter_400Regular', color: AUTH.navy },
  note: { flexDirection: 'row', gap: 10, borderWidth: 1, borderRadius: 14, padding: 12 },
  or: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  rule: { flex: 1, height: 1, backgroundColor: AUTH.border },
});
