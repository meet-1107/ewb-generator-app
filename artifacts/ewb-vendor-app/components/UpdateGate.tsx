import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { AppState, Platform, StyleSheet, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Feather } from '@expo/vector-icons';
import { Button, Sheet, TextBlock } from '@/components/AppUI';
import { useColors } from '@/hooks/useColors';
import { api } from '@/lib/api';
import { appVersionCode, openPlayStore } from '@/lib/play-store';

/** When the user last tapped "Later", and for which release: asked again after LATER_DAYS. */
const LATER_KEY = 'ewb-vendor-v1:update-later';
const LATER_DAYS = 3;

/**
 * Android app updates set in the admin panel (Settings & health → app version): when the Play
 * Store has a newer version than this one, a sheet slides up from the bottom with Update now /
 * Later. Later asks again after 3 days (or at once for a newer release). Never forced.
 * Checked at start and each time the app comes back.
 */
export default function UpdateGate({ children }: { children: ReactNode }) {
  const colors = useColors();
  const current = appVersionCode();
  const [offer, setOffer] = useState<{ latest: number; message: string; storeUrl?: string } | null>(null);

  const check = useCallback(async () => {
    if (Platform.OS !== 'android' || !current) return;
    try {
      const update = (await api.config()).androidUpdate;
      // Either setting from the admin panel names a newer release.
      const latest = Math.max(update?.latestVersionCode ?? 0, update?.minVersionCode ?? 0);
      if (!update || latest <= current) return;
      const saved = JSON.parse((await AsyncStorage.getItem(LATER_KEY).catch(() => null)) ?? 'null') as { latest: number; at: number } | null;
      if (saved && saved.latest >= latest && Date.now() - saved.at < LATER_DAYS * 86_400_000) return;
      setOffer({ latest, message: update.message || 'A new version of E-Way Easy is on the Play Store, with fixes and improvements.', storeUrl: update.storeUrl });
    } catch {
      // Offline or the server is busy: keep working; the next start checks again.
    }
  }, [current]);

  useEffect(() => {
    void check();
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') void check(); });
    return () => subscription.remove();
  }, [check]);

  const later = () => {
    if (offer) void AsyncStorage.setItem(LATER_KEY, JSON.stringify({ latest: offer.latest, at: Date.now() })).catch(() => undefined);
    setOffer(null);
  };
  const update = () => {
    const url = offer?.storeUrl;
    setOffer(null);
    void openPlayStore(url).catch(() => undefined);
  };

  return (
    <>
      {children}
      <Sheet
        visible={Boolean(offer)}
        onClose={later}
        title="New update available"
        scroll={false}
        footer={<View style={{ flexDirection: 'row', gap: 10 }}>
          <Button title="Later" variant="outline" onPress={later} style={{ flex: 1 }} testID="update-later" />
          <Button title="Update now" icon="download" onPress={update} style={{ flex: 2 }} testID="update-now" />
        </View>}
      >
        <View style={styles.body}>
          <View style={[styles.icon, { backgroundColor: colors.accent }]}><Feather name="download-cloud" size={26} color={colors.primary} /></View>
          <TextBlock size={14} color={colors.mutedForeground} style={{ flex: 1, lineHeight: 20 }}>{offer?.message}</TextBlock>
        </View>
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  body: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 18, paddingBottom: 6 },
  icon: { width: 52, height: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
});
