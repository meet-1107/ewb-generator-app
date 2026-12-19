import React from 'react';
import { Linking, ScrollView, Share, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Card, ScreenHeader, TextBlock } from '@/components/AppUI';
import { GuideImage } from '@/components/GuideImage';
import { useColors } from '@/hooks/useColors';
import { EINVOICE_PORTAL_URL } from '@/lib/einvoice';
import { EINVOICE_GUIDE_STEPS, einvoiceGuideText } from '@/lib/einvoice-guide';
import { useAppStore } from '@/state/app-store';

const BEFORE = [
  'E-invoicing is on for your GSTIN on the portal (it applies above ₹5 crore turnover).',
  'You have your e-invoice portal login and the registered mobile for the OTP.',
  'This API login is separate from your e-way bill API login, even for the same GSTIN. Make it once for each GSTIN.',
];

const REFUSED = [
  'It was made for another GSP or software: make a new one for our GSP (step 5).',
  'The password has symbols: make one with letters and digits only.',
  'The e-way bill API login or the GST portal login was typed instead of the e-invoice API login.',
];

/** How to create the e-invoice API login, step by step (lib/einvoice-guide.ts). Opened from the E-invoice tab. */
export default function EinvoiceGuideScreen() {
  const params = useLocalSearchParams<{ gstin?: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const store = useAppStore();
  const gstin = params.gstin?.toUpperCase();

  const share = () => void Share.share({ message: einvoiceGuideText(gstin, store.business?.name) }).catch(() => undefined);
  // Back to the E-invoice tab below (`at`: opens the login again even for the same GSTIN).
  const addLogin = () => router.dismissTo({ pathname: '/(tabs)/einvoice', params: gstin ? { gstin, at: String(Date.now()) } : {} });

  const bullets = (lines: string[]) => lines.map((line) => (
    <View key={line} style={styles.bullet}>
      <View style={[styles.dot, { backgroundColor: colors.primary }]} />
      <TextBlock size={13} style={{ flex: 1, lineHeight: 19 }}>{line}</TextBlock>
    </View>
  ));

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader title="E-invoice API login" subtitle="How to create it · about 5 minutes" />
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: 24 }]}>
        <Card style={{ gap: 10 }}>
          <TextBlock size={15} weight="semibold">Before you start</TextBlock>
          {bullets(BEFORE)}
        </Card>

        {EINVOICE_GUIDE_STEPS.map((step, index) => (
          <Card key={step.title} style={{ gap: 10 }}>
            <View style={styles.stepHead}>
              <View style={[styles.stepNo, { backgroundColor: colors.primary }]}>
                <TextBlock size={13} weight="bold" color={colors.primaryForeground}>{String(index + 1)}</TextBlock>
              </View>
              <TextBlock size={15} weight="semibold" style={{ flex: 1 }}>{step.title}</TextBlock>
            </View>
            {step.points.map((point) => <TextBlock key={point} size={13} style={{ lineHeight: 19 }}>{point}</TextBlock>)}
            {step.image ? <GuideImage source={step.image} label={step.title} /> : null}
            {step.tip ? (
              <View style={[styles.tip, { backgroundColor: colors.muted }]}>
                <TextBlock size={12} color={colors.mutedForeground} style={{ lineHeight: 17 }}>{step.tip}</TextBlock>
              </View>
            ) : null}
          </Card>
        ))}

        <Card style={{ gap: 10 }}>
          <TextBlock size={15} weight="semibold">If the login is refused</TextBlock>
          {bullets(REFUSED)}
        </Card>

        <Button title="Send these steps to my CA" icon="share-2" variant="outline" onPress={share} testID="einvoice-guide-share" />
      </ScrollView>
      <View style={[styles.footer, { borderTopColor: colors.border, backgroundColor: colors.background, paddingBottom: 12 + insets.bottom }]}>
        <Button title="Open portal" icon="external-link" variant="outline" onPress={() => void Linking.openURL(EINVOICE_PORTAL_URL)} style={{ flex: 1 }} />
        <Button title="I have it: add login" icon="key" onPress={addLogin} style={{ flex: 1.3 }} testID="einvoice-guide-add" />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 12, maxWidth: 720, width: '100%', alignSelf: 'center' },
  bullet: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  dot: { width: 6, height: 6, borderRadius: 3, marginTop: 7 },
  stepHead: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  stepNo: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  tip: { borderRadius: 12, padding: 10 },
  footer: { flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
});
