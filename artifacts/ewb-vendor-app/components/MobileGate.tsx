import React, { useState, type ReactNode } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Field, TextBlock } from '@/components/AppUI';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { useColors } from '@/hooks/useColors';
import { validMobile } from '@/lib/domain';
import { useAppSelector } from '@/state/app-store';
import { useAuth } from '@/state/auth';

/**
 * Every account needs a business mobile number. New accounts give it in setup; accounts made before
 * it was required are asked here, once: the app stays mounted underneath and this covers it until the
 * number is saved (it then syncs with the business details, so other devices and the website skip it).
 */
export default function MobileGate({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const business = useAppSelector((store) => store.business);
  const saveBusiness = useAppSelector((store) => store.saveBusiness);
  const colors = useColors();
  const ask = auth.signedIn && !auth.previewMode && Boolean(business) && !validMobile(business?.phone);
  return (
    <View style={{ flex: 1 }}>
      {children}
      {ask && business ? (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]}>
          <MobileScreen
            businessName={business.name}
            onSave={(phone) => saveBusiness({ ...business, phone })}
            onSignOut={() => void auth.signOut()}
          />
        </View>
      ) : null}
    </View>
  );
}

function MobileScreen({ businessName, onSave, onSignOut }: { businessName: string; onSave: (phone: string) => Promise<void>; onSignOut: () => void }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [phone, setPhone] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const value = phone.trim();
    if (!value) return setError('Enter your mobile number.');
    if (!validMobile(value)) return setError('Enter a 10-digit mobile number.');
    setError('');
    setBusy(true);
    try {
      await onSave(value);
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAwareScrollViewCompat style={{ flex: 1, backgroundColor: colors.background }} contentContainerStyle={[styles.body, { paddingTop: insets.top + 28, paddingBottom: insets.bottom + 28 }]}>
      <Image source={require('@/assets/images/icon.png')} style={styles.logo} />
      <View style={{ gap: 6 }}>
        <TextBlock size={24} weight="bold">Add your mobile number</TextBlock>
        <TextBlock size={14} color={colors.mutedForeground} style={{ lineHeight: 21 }}>A mobile number is now required for every account. Add your business mobile number once to continue.</TextBlock>
        {businessName ? <TextBlock size={13} weight="semibold" color={colors.mutedForeground}>{businessName}</TextBlock> : null}
      </View>
      <Field
        label="Mobile number"
        value={phone}
        onChangeText={(value) => { setPhone(value); if (error) setError(''); }}
        placeholder="98765 43210"
        keyboardType="phone-pad"
        autoComplete="tel"
        textContentType="telephoneNumber"
        returnKeyType="done"
        onSubmitEditing={() => void save()}
        error={error}
        hint="10 digits, starting with 6, 7, 8 or 9."
        required
        testID="mobile-gate-phone"
      />
      <Button title="Save and continue" icon="check" onPress={() => void save()} loading={busy} disabled={busy} testID="mobile-gate-save" />
      <Button title="Sign out" variant="ghost" onPress={onSignOut} />
    </KeyboardAwareScrollViewCompat>
  );
}

const styles = StyleSheet.create({
  body: { padding: 20, gap: 18, maxWidth: 560, width: '100%', alignSelf: 'center' },
  logo: { width: 56, height: 56, borderRadius: 14 },
});
