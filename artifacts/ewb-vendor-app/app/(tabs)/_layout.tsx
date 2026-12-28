import React, { useEffect, useRef, useState } from 'react';
import { Animated, BackHandler, Platform, Pressable, StyleSheet, Text, View, type ColorValue } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { BlurView } from 'expo-blur';
import { isLiquidGlassAvailable } from 'expo-glass-effect';
import { Redirect, router, Tabs, usePathname } from 'expo-router';
import { NativeTabs } from 'expo-router/unstable-native-tabs';
import { SymbolView } from 'expo-symbols';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '@/state/auth';
import { useAppSelector } from '@/state/app-store';
import { useColors } from '@/hooks/useColors';
import { tr, useLanguage } from '@/lib/i18n';
import { ListRow, StatusPill } from '@/components/AppUI';
import { EinvoiceIcon } from '@/components/EinvoiceIcon';
import { EMBEDDED } from '@/lib/embed';

type FeatherName = keyof typeof Feather.glyphMap;
type TabDef = { name: string; title: string; icon: FeatherName | 'einvoice'; symbol: string; md: string };

const tabs: readonly TabDef[] = [
  { name: 'index', title: 'Dashboard', icon: 'home', symbol: 'house', md: 'home' },
  { name: 'invoices', title: 'Invoices', icon: 'file-text', symbol: 'doc.text', md: 'description' },
  { name: 'ewbs', title: 'E-way bills', icon: 'truck', symbol: 'shippingbox', md: 'local_shipping' },
  { name: 'einvoice', title: 'E-invoice', icon: 'einvoice', symbol: 'checkmark.seal', md: 'verified' },
  { name: 'more', title: 'More', icon: 'more-horizontal', symbol: 'ellipsis.circle', md: 'more_horiz' },
];

/** Opened from the "More" sheet, not the bar. On Android they stay tab screens, so the bar stays, with More lit. */
const moreScreens = [
  { name: 'buyers', path: '/buyers', title: 'Parties', icon: 'users', detail: 'Customers and suppliers' },
  { name: 'products', path: '/products', title: 'Products', icon: 'package', detail: 'Products and services' },
  { name: 'orders', path: '/orders', title: 'Customer orders', icon: 'shopping-bag', detail: 'Orders from your catalogue link' },
] as const;

function NativeTabLayout() {
  const language = useLanguage();
  return (
    <NativeTabs>
      {tabs.map((tab) => (
        <NativeTabs.Trigger key={tab.name} name={tab.name}>
          <NativeTabs.Trigger.Icon sf={{ default: tab.symbol, selected: `${tab.symbol}.fill` } as never} md={tab.md as never} />
          <NativeTabs.Trigger.Label>{tr(tab.title, language)}</NativeTabs.Trigger.Label>
        </NativeTabs.Trigger>
      ))}
      {/* iOS's native bar can't open a sheet: its More page links to the saved parties and products instead. */}
      {moreScreens.map((screen) => <NativeTabs.Trigger key={screen.name} name={screen.name} hidden />)}
    </NativeTabs>
  );
}

function TabIcon({ tab, color, focused }: { tab: TabDef; color: ColorValue; focused: boolean }) {
  if (Platform.OS === 'ios') return <SymbolView name={(focused ? `${tab.symbol}.fill` : tab.symbol) as never} tintColor={color} size={22} />;
  if (tab.icon === 'einvoice') return <EinvoiceIcon size={21} color={color} />;
  return <Feather name={tab.icon} size={21} color={color} />;
}

/** Parties, Products and Customer orders, in a sheet that rises above the tab bar and leaves the bar in view. */
function MoreSheet({ open, barHeight, onClose }: { open: boolean; barHeight: number; onClose: () => void }) {
  const colors = useColors();
  const language = useLanguage();
  const newOrders = useAppSelector((store) => store.orders.filter((order) => order.status === 'new').length);
  const slide = useRef(new Animated.Value(0)).current;
  const [shown, setShown] = useState(open);

  useEffect(() => {
    if (open) setShown(true);
    Animated.timing(slide, { toValue: open ? 1 : 0, duration: 180, useNativeDriver: true }).start(({ finished }) => {
      if (finished && !open) setShown(false);
    });
  }, [open, slide]);

  useEffect(() => {
    if (!open) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => back.remove();
  }, [open, onClose]);

  if (!shown) return null;
  return (
    <View style={[StyleSheet.absoluteFill, styles.moreArea, { bottom: barHeight }]} pointerEvents={open ? 'auto' : 'none'}>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: colors.overlay, opacity: slide }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel={tr('Close', language)} />
      </Animated.View>
      <Animated.View
        style={[styles.sheet, { backgroundColor: colors.elevated, borderColor: colors.border, transform: [{ translateY: slide.interpolate({ inputRange: [0, 1], outputRange: [220, 0] }) }] }]}
        accessibilityViewIsModal
      >
        <View style={[styles.grabber, { backgroundColor: colors.input }]} />
        {moreScreens.map((screen) => (
          <ListRow key={screen.name} icon={screen.icon} title={screen.title} detail={screen.detail} testID={`more-${screen.name}`}
            right={screen.name === 'orders' && newOrders ? <StatusPill label={`New · ${newOrders}`} tone="blue" /> : undefined}
            onPress={() => {
              onClose();
              router.navigate(screen.path);
            }} />
        ))}
      </Animated.View>
    </View>
  );
}

function ClassicTabLayout() {
  const colors = useColors();
  const language = useLanguage();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);
  const isIOS = Platform.OS === 'ios';
  const isWeb = Platform.OS === 'web';
  const bottom = isWeb ? 10 : Math.max(insets.bottom, 8);
  const barHeight = 58 + bottom;
  // The bar takes its tint from the open screen only, so each tab colours itself: while the More
  // sheet is open only More is lit, and on the screens it opens (Parties, Products) More stays lit.
  const onMoreScreen = moreScreens.some((screen) => screen.path === pathname);
  const lit = (tab: TabDef, focused: boolean) => (moreOpen ? tab.name === 'more' : focused || (tab.name === 'more' && onMoreScreen));
  const tint = (on: boolean) => (on ? colors.primary : colors.mutedForeground);
  const closeMore = React.useCallback(() => setMoreOpen(false), []);
  return (
    <View style={styles.fill}>
      <Tabs screenOptions={{
        headerShown: false,
        // A tab not in view is not redrawn on every save or sync; it catches up when opened.
        freezeOnBlur: true,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.mutedForeground,
        tabBarLabelStyle: { fontFamily: 'Inter_600SemiBold', fontSize: 10.5, marginTop: 1 },
        tabBarItemStyle: { paddingTop: 4 },
        // Inside the website its own menu does this.
        tabBarStyle: EMBEDDED ? { display: 'none' } : {
          position: 'absolute',
          height: barHeight,
          paddingBottom: bottom,
          backgroundColor: isIOS ? 'transparent' : colors.card,
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: colors.border,
          elevation: 0,
        },
        tabBarBackground: () => isIOS
          ? <BlurView intensity={90} tint={colors.isDark ? 'dark' : 'light'} style={StyleSheet.absoluteFill} />
          : <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.card }]} />,
      }}>
        {tabs.map((tab) => (
          <Tabs.Screen key={tab.name} name={tab.name}
            listeners={tab.name === 'more'
              ? { tabPress: (event) => { event.preventDefault(); setMoreOpen((open) => !open); } }
              : { tabPress: closeMore }}
            options={{
              title: tr(tab.title, language),
              tabBarAccessibilityLabel: tr(tab.title, language),
              tabBarIcon: ({ focused }) => <TabIcon tab={tab} color={tint(lit(tab, focused))} focused={lit(tab, focused)} />,
              tabBarLabel: ({ focused }) => <Text numberOfLines={1} style={[styles.label, { color: tint(lit(tab, focused)) }]}>{tr(tab.title, language)}</Text>,
            }} />
        ))}
        {moreScreens.map((screen) => <Tabs.Screen key={screen.name} name={screen.name} options={{ href: null }} />)}
      </Tabs>
      <MoreSheet open={moreOpen} barHeight={barHeight} onClose={closeMore} />
    </View>
  );
}

export default function TabLayout() {
  const { signedIn, isLoading } = useAuth();
  const isHydrated = useAppSelector((store) => store.isHydrated);
  const hasBusiness = useAppSelector((store) => Boolean(store.business));
  if (isLoading || !isHydrated) return null;
  if (!signedIn) return <Redirect href="/sign-in" />;
  if (!hasBusiness) return <Redirect href="/setup" />;
  return isLiquidGlassAvailable() ? <NativeTabLayout /> : <ClassicTabLayout />;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // As the bar's own label (tabBarLabelStyle): one centred line under the icon.
  label: { fontFamily: 'Inter_600SemiBold', fontSize: 10.5, marginTop: 1, textAlign: 'center', backgroundColor: 'transparent' },
  moreArea: { overflow: 'hidden', justifyContent: 'flex-end' },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: 0,
    paddingTop: 8,
    paddingBottom: 10,
    paddingHorizontal: 6,
    elevation: 12,
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: -4 },
  },
  grabber: { width: 38, height: 4, borderRadius: 2, alignSelf: 'center', marginBottom: 6 },
});
