import React, { useEffect, useRef } from 'react';
import { Animated, Pressable, StyleSheet, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { router, usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TextBlock } from '@/components/AppUI';
import { useColors } from '@/hooks/useColors';
import { markNoticesRead, useNotices } from '@/state/notices';
import { useAuth } from '@/state/auth';

/** Screens where the bubble would cover the flow or the chat itself. */
const HIDDEN_ON = ['/support', '/sign-in', '/setup', '/ewb-setup'];

/**
 * A chat bubble at the bottom right, shown only while support has sent a message the user has
 * not read (PushManager loads notices on start, on a push and when the app comes back).
 * Tap opens the chat; × dismisses it (the message stays in the chat).
 */
export function SupportBubble() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const auth = useAuth();
  const pathname = usePathname();
  const { notices } = useNotices();
  const message = notices.find((notice) => notice.kind === 'support' && !notice.read) ?? null;
  const show = Boolean(auth.signedIn && message && !HIDDEN_ON.some((path) => pathname.startsWith(path)));
  const appear = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.spring(appear, { toValue: show ? 1 : 0, useNativeDriver: true, friction: 6 }).start();
  }, [show, appear]);

  if (!show || !message) return null;
  const open = () => {
    void markNoticesRead([message.id]);
    router.push('/support');
  };
  const dismiss = () => void markNoticesRead([message.id]);

  return (
    <Animated.View pointerEvents="box-none" style={[styles.wrap, { bottom: insets.bottom + 86, opacity: appear, transform: [{ scale: appear.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] }) }] }]}>
      <Pressable onPress={open} style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]} accessibilityRole="button" accessibilityLabel={`New message from support: ${message.body}`}>
        <View style={{ flex: 1, gap: 2 }}>
          <TextBlock size={12} weight="bold" color={colors.primary}>E-Way Easy Support</TextBlock>
          <TextBlock size={13} numberOfLines={2}>{message.body}</TextBlock>
        </View>
        <Pressable onPress={dismiss} hitSlop={12} accessibilityRole="button" accessibilityLabel="Dismiss support message" style={styles.close}>
          <Feather name="x" size={16} color={colors.mutedForeground} />
        </Pressable>
      </Pressable>
      <Pressable onPress={open} style={[styles.bubble, { backgroundColor: colors.primary }]} accessibilityRole="button" accessibilityLabel="Open support chat">
        <Feather name="message-circle" size={26} color="#ffffff" />
        <View style={styles.dot} />
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', right: 16, left: 16, flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'flex-end', gap: 10 },
  card: { flexShrink: 1, maxWidth: 260, flexDirection: 'row', alignItems: 'flex-start', gap: 8, borderWidth: 1, borderRadius: 14, padding: 12, elevation: 6, shadowColor: '#000', shadowOpacity: 0.15, shadowRadius: 8, shadowOffset: { width: 0, height: 3 } },
  close: { paddingTop: 1 },
  bubble: { width: 58, height: 58, borderRadius: 29, alignItems: 'center', justifyContent: 'center', elevation: 8, shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 8, shadowOffset: { width: 0, height: 4 } },
  dot: { position: 'absolute', top: 6, right: 6, width: 14, height: 14, borderRadius: 7, backgroundColor: '#e5484d', borderWidth: 2, borderColor: '#ffffff' },
});
