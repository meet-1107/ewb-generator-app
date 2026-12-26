import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, Linking, Platform, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { Button, TextBlock } from '@/components/AppUI';
import { AgreeBox, AUTH, AUTH_MAX_WIDTH, AuthButton, AuthCorner, AuthField, AuthHero, AuthLink, AuthNote, AuthOr, authScale, AuthWaves, SIDE } from '@/components/AuthParts';
import { PENDING_CONSENT_KEY, PRIVACY_URL, TERMS_URL, pendingConsent } from '@/lib/legal';
import { useAuth } from '@/state/auth';
import { ApiError } from '@/lib/api';
import { authErrorMessage } from '@/lib/auth-types';
import { useAppStore } from '@/state/app-store';
import { useColors } from '@/hooks/useColors';

type Mode = 'sign-in' | 'register' | 'code' | 'reset';
const CODE_PATTERN = /^\d{6}$/;
/** The sign-up form's parts without the gaps between them. */
const FORM_HEIGHT = 362;
/** Set once an account was signed in on this phone: after signing out, its owner is asked to sign in, not to sign up. */
const SIGNED_IN_BEFORE_KEY = 'ewb-vendor-v1:signed-in-before';

/**
 * The first screen. Someone new on this phone gets the sign-up form (after the owner's design): nothing on it
 * works before the Terms and Privacy Policy box is ticked. A phone that was signed in before gets the sign-in form.
 */
export default function LoginScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const screen = useWindowDimensions();
  const auth = useAuth();
  const store = useAppStore();
  /** Null until it is known whether this phone was signed in before. */
  const [firstMode, setFirstMode] = useState<Mode | null>(null);
  const [mode, setMode] = useState<Mode>('register');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [resendIn, setResendIn] = useState(0);
  const [busy, setBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  /** Terms & Privacy Policy accepted at sign-up (required to create an account). */
  const [agreed, setAgreed] = useState(false);
  /** Taps on something that waits for the box. */
  const [nudge, setNudge] = useState(0);
  const locked = mode === 'register' && !agreed;
  const onLocked = () => { Keyboard.dismiss(); setNudge((count) => count + 1); };
  // Recorded on the server by ConsentGate once the new account is signed in.
  const rememberConsent = (forEmail = '') => AsyncStorage.setItem(PENDING_CONSENT_KEY, pendingConsent(forEmail)).catch(() => undefined);
  const [message, setMessage] = useState<{ text: string; tone: 'info' | 'warning' | 'success' } | null>(null);
  const [pending, setPending] = useState(false);
  const [emailTaken, setEmailTaken] = useState(false);
  const submitting = useRef(false);

  useEffect(() => {
    let active = true;
    void AsyncStorage.getItem(SIGNED_IN_BEFORE_KEY).catch(() => null).then((saved) => {
      if (!active) return;
      const start: Mode = saved === '1' ? 'sign-in' : 'register';
      setMode(start);
      setFirstMode(start);
    });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!auth.signedIn || auth.previewMode) return;
    void AsyncStorage.setItem(SIGNED_IN_BEFORE_KEY, '1').catch(() => undefined);
    // Whoever signs out while this screen is still open comes back to the sign-in form, not to the code step.
    // Their tick does not count for the next person.
    setMode('sign-in');
    setAgreed(false);
    setPassword('');
    setMessage(null);
  }, [auth.signedIn, auth.previewMode]);

  // Session-aware routing: a restored or new verified session goes straight to the app.
  useEffect(() => {
    if (auth.isLoading || !store.isHydrated) return;
    // Signing in again (sign-out cleared this phone): wait for the account's details
    // from the server, so an existing business is never asked to set up again.
    if (auth.signedIn && (store.business || store.accountLoaded)) {
      router.replace(store.business ? '/(tabs)' : '/setup');
    }
  }, [auth.isLoading, auth.signedIn, store.business, store.accountLoaded, store.isHydrated]);

  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = setTimeout(() => setResendIn((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendIn]);

  const go = (next: Mode, note: typeof message = null) => {
    setMode(next);
    setMessage(note);
    setPending(false);
    setEmailTaken(false);
    if (next !== 'code') setCode('');
  };
  const warn = (text: string) => setMessage({ text, tone: 'warning' });

  /** Runs one auth step at a time; extra taps while it runs are ignored. */
  const run = async (step: () => Promise<void>) => {
    if (submitting.current) return;
    submitting.current = true;
    Keyboard.dismiss();
    setBusy(true);
    setMessage(null);
    setPending(false);
    setEmailTaken(false);
    try {
      await step();
    } catch (error) {
      const codeName = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
      if (codeName === 'auth/pending-registration') setPending(true);
      if (codeName === 'auth/email-already-in-use') setEmailTaken(true);
      warn(error instanceof ApiError ? error.message : authErrorMessage(error));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  // Google sign-in also creates the account on first use; the routing effect then opens the app.
  const continueWithGoogle = async () => {
    Keyboard.dismiss();
    // Creating an account (this screen) needs the box; signing in asks after sign-in if needed.
    if (locked) return onLocked();
    if (mode === 'register') await rememberConsent();
    setGoogleBusy(true);
    setMessage(null);
    try {
      await auth.signInWithGoogle();
    } catch (error) {
      warn(authErrorMessage(error));
    } finally {
      setGoogleBusy(false);
    }
  };

  const validEmail = () => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());

  const signIn = () => run(async () => {
    if (!validEmail()) return warn('Enter the email address for your account.');
    if (!password) return warn('Enter your password.');
    await auth.signIn(email, password);
  });

  const sendCode = (resend = false) => run(async () => {
    if (!agreed) return onLocked();
    if (!validEmail()) return warn('Enter a valid email address.');
    if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) return warn('Use at least 8 characters with letters and numbers.');
    const cooldown = await auth.sendRegistrationCode(email);
    setResendIn(cooldown);
    setMode('code');
    setMessage({ text: resend ? 'A new code is on its way.' : `We sent a 6-digit code to ${email.trim().toLowerCase()}. It expires in 5 minutes.`, tone: 'info' });
  });

  const verifyCode = () => run(async () => {
    if (!CODE_PATTERN.test(code.trim())) return warn('Enter the 6-digit code from the email.');
    await auth.completeRegistration(email, password, code);
    await rememberConsent(email);
    // Straight into the app: the password was typed a minute ago. The routing effect opens the next screen.
    try {
      await auth.signIn(email, password);
    } catch {
      setPassword('');
      go('sign-in', { text: 'Account created and email verified. Sign in to continue.', tone: 'success' });
    }
  });

  const reset = () => run(async () => {
    if (!validEmail()) return warn('Enter the email address for your account.');
    await auth.resetPassword(email);
    go('sign-in', { text: 'If an account exists for this email, a password reset link has been sent.', tone: 'info' });
  });

  // An unfinished registration (signed in but unverified) is sent back to the code step.
  const finishPending = async () => {
    if (auth.user?.email) setEmail(auth.user.email);
    await auth.signOut().catch(() => undefined);
    go('register', { text: 'Enter your password again and we will email you a new code.', tone: 'info' });
  };

  // Signed in: the loader stays while this phone's saved data loads and the routing effect
  // opens the app, so the sign-in form never flashes on the way to the dashboard.
  if (firstMode === null || auth.isLoading || (auth.signedIn && (!store.isHydrated || store.business || store.accountLoaded))) {
    return <View style={[styles.loading, { backgroundColor: colors.background }]}><ActivityIndicator color={colors.primary} /></View>;
  }
  if (auth.signedIn && store.isHydrated && !store.business && !store.accountLoaded) {
    const failed = store.syncState === 'error' || store.syncState === 'offline';
    return (
      <View style={[styles.loading, { backgroundColor: colors.background, gap: 14, padding: 24 }]}>
        {failed ? null : <ActivityIndicator color={colors.primary} />}
        <TextBlock size={15} weight="semibold" style={{ textAlign: 'center' }}>{failed ? 'Could not load your account' : 'Loading your account…'}</TextBlock>
        {failed ? (
          <>
            <TextBlock size={13} color={colors.mutedForeground} style={{ textAlign: 'center' }}>Check your internet connection. Your business details are safe in your account.</TextBlock>
            <Button title="Try again" icon="refresh-cw" onPress={() => void store.syncNow()} testID="account-retry" />
            <Button title="Sign out" variant="ghost" onPress={() => void auth.signOut()} />
          </>
        ) : null}
      </View>
    );
  }

  // A non-breaking hyphen in "e-Invoice": the word stays on one line.
  const ABOUT = 'We provide Eway Bill, GST Invoice, e‑Invoice, Product Catalogue and Customer Order Management.';
  const { title, size, subtitle, action } = {
    register: { title: 'Welcome', size: 38, subtitle: ABOUT, action: 'Send verification code' },
    'sign-in': { title: 'Welcome back', size: 25, subtitle: ABOUT, action: 'Sign in' },
    code: { title: 'Verify your email', size: 26, subtitle: `Enter the code we sent to ${email.trim().toLowerCase()}`, action: 'Verify and create account' },
    reset: { title: 'Reset your password', size: 26, subtitle: "We'll email you a link to choose a new password.", action: 'Send reset link' },
  }[mode];
  const primary = () => (mode === 'sign-in' ? signIn() : mode === 'register' ? sendCode() : mode === 'code' ? verifyCode() : reset());
  const localPreview = !auth.firebaseConfigured && __DEV__;
  const off = !auth.firebaseConfigured;
  // The sign-up form fills the screen like the design: a tall phone gets more air between the parts, a short one scrolls.
  const scale = authScale(screen.width);
  const top = insets.top + (Platform.OS === 'web' ? 40 : 20);
  const waves = Math.max(250 * scale, 66 + insets.bottom);
  const gap = Math.min(18, Math.max(10, (screen.height - top - 474 * scale - FORM_HEIGHT - waves) / 9));

  const google = <AuthButton google title="Continue with Google" onPress={() => void continueWithGoogle()} loading={googleBusy} disabled={off || busy} locked={locked} onLocked={onLocked} testID="auth-google" />;

  return (
    <View style={{ flex: 1, backgroundColor: AUTH.background }}>
      <StatusBar style="dark" />
      <KeyboardAwareScrollViewCompat
        style={{ flex: 1 }}
        contentContainerStyle={{ flexGrow: 1 }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        bottomOffset={70}
      >
        <AuthCorner />
        <View style={[styles.body, { paddingTop: top, gap }]}>
          <AuthHero title={title} size={screen.width < 350 ? Math.round(size * 0.84) : size} subtitle={subtitle} talk={mode === 'register' || mode === 'sign-in'} />
          {auth.sessionExpired && !auth.user && mode === 'sign-in' && !message ? <AuthNote tone="info" text="Please sign in again. Your password or account changed, so this device was signed out." /> : null}
          {auth.user && !auth.user.verified && (mode === 'sign-in' || mode === 'register') && !message ? <AuthNote tone="warning" text="This account's email is not verified yet." action="Verify email" onAction={() => void finishPending()} /> : null}
          {localPreview ? <AuthButton title="Open local preview" onPress={auth.enterPreview} testID="preview-entry" /> : null}
          {off && !localPreview ? <AuthNote tone="warning" text="Connect this app to your Firebase project to enable sign-in." /> : null}

          {mode === 'register' ? (
            <AgreeBox checked={agreed} onToggle={() => setAgreed((value) => !value)} nudge={nudge} onTerms={() => void Linking.openURL(TERMS_URL)} onPrivacy={() => void Linking.openURL(PRIVACY_URL)} />
          ) : null}
          {mode === 'register' || mode === 'sign-in' ? google : null}

          {mode === 'code' ? (
            <AuthField icon="hash" label="6-digit code" value={code} onChangeText={(value) => setCode(value.replace(/\D/g, '').slice(0, 6))} placeholder="••••••" keyboardType="number-pad" maxLength={6} autoComplete="one-time-code" textContentType="oneTimeCode" returnKeyType="done" onSubmitEditing={() => void verifyCode()} testID="auth-code" />
          ) : (
            <AuthField icon="mail" label="Email address" value={email} onChangeText={setEmail} placeholder="you@business.com" keyboardType="email-address" autoCapitalize="none" autoComplete="email" textContentType="emailAddress" returnKeyType="next" locked={locked} onLocked={onLocked} testID="auth-email" />
          )}
          {mode === 'sign-in' || mode === 'register' ? (
            <AuthField icon="lock" label="Password" value={password} onChangeText={setPassword} placeholder={mode === 'register' ? 'Min. 8 letters and numbers' : 'Your password'} secureTextEntry autoCapitalize="none" autoComplete={mode === 'register' ? 'new-password' : 'current-password'} textContentType={mode === 'register' ? 'newPassword' : 'password'} returnKeyType="go" onSubmitEditing={() => void primary()} locked={locked} onLocked={onLocked} testID="auth-password" />
          ) : null}
          {mode === 'sign-in' || mode === 'register' ? <View style={{ alignSelf: 'flex-end' }}><AuthLink onPress={() => go('reset')} testID="auth-forgot">Forgot password?</AuthLink></View> : null}

          {message ? (
            <AuthNote
              tone={message.tone}
              text={message.text}
              action={pending ? 'Verify email' : emailTaken ? 'Sign in' : undefined}
              onAction={pending ? () => go('register', { text: 'Enter your password and we will email you a new code.', tone: 'info' }) : emailTaken ? () => go('sign-in') : undefined}
            />
          ) : null}
          <AuthButton title={action} onPress={() => void primary()} loading={busy} disabled={off || googleBusy} locked={locked} onLocked={onLocked} testID="auth-submit" />

          {mode === 'code' ? (
            <View style={styles.links}>
              <AuthLink onPress={() => go('register')}>Change email</AuthLink>
              <AuthLink onPress={() => void sendCode(true)} disabled={busy || resendIn > 0} testID="auth-resend">{resendIn > 0 ? `Resend code in ${resendIn}s` : 'Resend code'}</AuthLink>
            </View>
          ) : (
            <>
              <AuthOr />
              <View style={styles.switchRow}>
                <TextBlock size={14} color={AUTH.text}>{mode === 'sign-in' ? "Don't have an account?" : mode === 'reset' ? 'Remembered it?' : 'Already have an account?'}</TextBlock>
                {mode === 'sign-in'
                  ? <AuthLink size={15} onPress={() => go('register')} testID="auth-create">Create account</AuthLink>
                  : <AuthLink size={15} onPress={() => go('sign-in')} testID="auth-back">Sign in</AuthLink>}
              </View>
            </>
          )}
          {/* The sign-up form has these links in the box above. */}
          {mode === 'sign-in' ? (
            <View style={styles.legalLinks}>
              <Pressable onPress={() => void Linking.openURL(TERMS_URL)} accessibilityRole="link" hitSlop={8}><TextBlock size={11} color={AUTH.text} style={{ textDecorationLine: 'underline' }}>Terms & Conditions</TextBlock></Pressable>
              <Pressable onPress={() => void Linking.openURL(PRIVACY_URL)} accessibilityRole="link" hitSlop={8}><TextBlock size={11} color={AUTH.text} style={{ textDecorationLine: 'underline' }}>Privacy Policy</TextBlock></Pressable>
            </View>
          ) : null}
        </View>
        <View style={{ marginTop: 'auto', paddingTop: gap }}><AuthWaves height={waves} /></View>
      </KeyboardAwareScrollViewCompat>
    </View>
  );
}

const styles = StyleSheet.create({
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  body: { width: '100%', maxWidth: AUTH_MAX_WIDTH, alignSelf: 'center', paddingHorizontal: SIDE },
  links: { flexDirection: 'row', justifyContent: 'space-between', minHeight: 24 },
  switchRow: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 7, flexWrap: 'wrap' },
  legalLinks: { flexDirection: 'row', justifyContent: 'center', gap: 18 },
});
